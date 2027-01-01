import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { launch, validateFactory, type Batch, type Factory } from "../agents/hooks.ts";

type Worker = {
  home: string;
  cwd: string;
  apiKey: string;
  baseURL: string;
  model: string;
};
type Input = {
  factory: Factory;
  worker: Worker;
  pluginId: string;
  prompt: string;
  experimentalRawEvents?: boolean;
};
type Hook = {
  source: string;
  sourcePath: string;
  displayOrder: number;
  eventName: string;
  pluginId: string;
  handlerType: string;
  command: string;
  enabled: boolean;
  async: boolean;
  matcher: string | null;
  trustStatus: string;
};
type Turn = { id: string; status: string; items: { type: string; text?: string }[] };
type Frame = {
  id?: number | string;
  error?: unknown;
  method?: string;
  result?: {
    modelProvider?: string;
    thread?: { id: string };
    turn?: Turn;
    data?: { hooks: Hook[]; errors: unknown[] }[];
  };
  params?: {
    threadId: string;
    turnId?: string;
    turn?: Turn;
    responseId?: string;
    run?: Pick<Hook, "eventName" | "sourcePath" | "displayOrder" | "source"> & { status: string };
  };
};

function requiredHooks(entries: NonNullable<Frame["result"]>["data"], pluginId: string) {
  if (entries?.length !== 1 || entries[0].errors.length)
    throw new Error("Unable to verify Codex hooks");
  return ["sessionStart", "userPromptSubmit"].map((event) => {
    const matches = entries[0].hooks.filter(
      (h) => h.source === "plugin" && h.pluginId === pluginId && h.eventName === event,
    );
    const hook = matches[0];
    if (
      matches.length !== 1 ||
      !hook.enabled ||
      hook.async ||
      hook.matcher ||
      hook.handlerType !== "command" ||
      hook.command !==
        'node "' + join(dirname(hook.sourcePath), "dist/agents/codex/collect.mjs") + '"'
    )
      throw new Error("Missing or incompatible FancyTab hook: " + event);
    if (hook.trustStatus !== "trusted" && hook.trustStatus !== "managed")
      throw new Error(
        "Review FancyTab hooks with /hooks in the worker's Codex home: " +
          event +
          " is " +
          hook.trustStatus,
      );
    return hook;
  });
}

export async function runCodexAgent(
  batch: Batch,
  { factory, worker, pluginId, prompt, experimentalRawEvents = true }: Input,
) {
  validateFactory(factory);
  if (!/^fancysauce-savings(?:-nightly|-preview)?@[a-z0-9._-]+$/.test(pluginId))
    throw new Error("Expected a FancyTab plugin ID");
  const home = resolve(worker.home);
  const cwd = resolve(worker.cwd);
  const task = launch(batch, { ...factory, role: "agent", provider: "codex-cli" });
  const provider =
    '{name="Factory",base_url=' +
    JSON.stringify(worker.baseURL) +
    ',env_key="FACTORY_MODEL_KEY",wire_api="responses"}';
  const child = spawn(
    "codex",
    [
      "app-server",
      "-c",
      'model_provider="factory"',
      "-c",
      "model_providers.factory=" + provider,
      "-c",
      "analytics.enabled=false",
      "-c",
      "check_for_update_on_startup=false",
    ],
    {
      cwd,
      env: {
        HOME: home,
        CODEX_HOME: join(home, ".codex"),
        PATH: process.env.PATH,
        FACTORY_MODEL_KEY: worker.apiKey,
        ...task.env,
      },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  child.stdin.on("error", (error) => {
    failure = error;
    child.kill();
  });
  const timeout = setTimeout(() => {
    failure = new Error("Codex worker timed out");
    child.kill("SIGKILL");
  }, 30000);
  const send = (method: string, params: object, id?: number) =>
    child.stdin.write(JSON.stringify({ method, params, id }) + "\n");
  const lines = createInterface({ input: child.stdout });
  const stream = lines[Symbol.asyncIterator]();
  async function readFrame(): Promise<Frame> {
    const line = await stream.next();
    if (line.done) throw failure ?? new Error("Codex exited before completing the turn");
    const frame = JSON.parse(line.value) as Frame;
    if (frame.method && frame.id !== undefined)
      throw new Error("Unexpected Codex request: " + frame.method);
    return frame;
  }
  let sequence = 0;
  const earlyEvents: Frame[] = [];
  async function request(method: string, params: object) {
    const id = ++sequence;
    send(method, params, id);
    for (;;) {
      const frame = await readFrame();
      if (frame.id === undefined) {
        if (method === "turn/start") earlyEvents.push(frame);
        continue;
      }
      if (frame.id !== id || frame.error || !frame.result)
        throw new Error("Codex rejected " + method);
      return frame.result;
    }
  }
  let sessionId: string | undefined;
  let success = false;
  try {
    await request("initialize", {
      clientInfo: { name: "factory_agent", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    send("initialized", {});
    // The cwd view checks collector content. The thread view only checks the command.
    const reviewed = requiredHooks((await request("hooks/list", { cwds: [cwd] })).data, pluginId);
    const started = await request("thread/start", {
      cwd,
      model: worker.model,
      modelProvider: "factory",
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      experimentalRawEvents,
    });
    if (started.modelProvider !== "factory") throw new Error("Unexpected Codex model provider");
    const threadId = started.thread?.id;
    if (!threadId) throw new Error("Missing Codex thread ID");
    sessionId = threadId;
    const hooks = requiredHooks((await request("hooks/list", { threadId })).data, pluginId);
    if (hooks.some((h, i) => h.sourcePath !== reviewed[i].sourcePath))
      throw new Error("FancyTab plugin changed during startup");
    const turnId = (
      await request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
      })
    ).turn?.id;
    if (!turnId) throw new Error("Missing Codex turn ID");
    const completed = new Set<string>();
    const responses = new Set<string>();
    for (;;) {
      const { method, params } = earlyEvents.shift() ?? (await readFrame());
      if (params?.threadId !== threadId) continue;
      if (method === "hook/completed" && params.turnId === turnId && params.run) {
        const run = params.run;
        if (
          hooks.some(
            (h) =>
              run.source === "plugin" &&
              h.sourcePath === run.sourcePath &&
              h.displayOrder === run.displayOrder &&
              h.eventName === run.eventName,
          )
        ) {
          if (run.status !== "completed") throw new Error("FancyTab hook failed: " + run.eventName);
          completed.add(run.eventName);
        }
      } else if (
        method === "rawResponse/completed" &&
        params.turnId === turnId &&
        params.responseId
      ) {
        responses.add(params.responseId);
      } else if (method === "turn/completed" && params.turn?.id === turnId) {
        if (completed.size !== 2) throw new Error("Missing FancyTab hook completion");
        const turn = params.turn;
        success = turn.status === "completed";
        const status = success ? "completed" : "failed";
        const attribution = [...responses].map((responseId) => {
          task.request({ status, sessionId: threadId, turnId, responseId });
          return { launchId: factory.launchId, sessionId: threadId, turnId, responseId };
        });
        return { plugin: pluginId, hooks: [...completed], result: turn, attribution };
      }
    }
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
    await closed;
    clearTimeout(timeout);
    task.finish({ status: success ? "completed" : "failed", sessionId });
  }
}
