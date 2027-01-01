import { spawn } from "node:child_process";
import { query, type SDKUserMessage, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { launch, validateFactory, type Factory, type Batch } from "../agents/hooks.ts";
import { stageCollector } from "./plugin.ts";

type Worker = { home: string; cwd: string; apiKey: string; baseURL?: string; model: string };
type Input = {
  pluginDir: string;
  factory: Factory;
  worker: Worker;
  prompt: string;
};

export async function runClaudeAgent(
  batch: Batch,
  { pluginDir, factory, worker, prompt }: Input,
  startQuery: typeof query = query,
) {
  validateFactory(factory);
  const plugin = stageCollector(pluginDir);
  const task = launch(batch, { ...factory, role: "agent", provider: "claude-code" });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  let workerClosed: Promise<void> | undefined;
  let sessionId: string | undefined;
  let result: SDKResultMessage | undefined;
  const requests = new Set<string>();
  // The SDK can start reading its input before the initialize acknowledgement arrives.
  let release!: (allowed: boolean) => void;
  const gate = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  async function* input(): AsyncGenerator<SDKUserMessage> {
    if (await gate)
      yield { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null };
  }
  try {
    const agent = startQuery({
      prompt: input(),
      options: {
        cwd: worker.cwd,
        // Query.close() returns before Claude finishes writing its configuration.
        spawnClaudeCodeProcess({ command, args, cwd, env, signal }) {
          const child = spawn(command, args, {
            cwd,
            env,
            signal,
            stdio: ["pipe", "pipe", "ignore"],
          });
          workerClosed = new Promise((resolve) => child.once("close", () => resolve()));
          return child;
        },
        abortController: controller,
        model: worker.model,
        plugins: [{ type: "local", path: plugin.path }],
        pluginDelivery: "initialize",
        settingSources: [],
        strictMcpConfig: true,
        tools: [],
        permissionMode: "dontAsk",
        persistSession: false,
        maxTurns: 1,
        env: {
          HOME: worker.home,
          PATH: process.env.PATH,
          CLAUDE_CONFIG_DIR: worker.home + "/.claude",
          ANTHROPIC_API_KEY: worker.apiKey,
          ANTHROPIC_BASE_URL: worker.baseURL,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_AUTOUPDATER: "1",
          ...task.env,
        },
      },
    });
    try {
      const init = await agent.initializationResult();
      if (init.plugins_applied !== true)
        throw new Error("Claude did not confirm the FancyTab plugin");
      release(true);
      for await (const message of agent) {
        if (message.type === "system" && message.subtype === "init") {
          if (!message.plugins.some((p) => p.name === plugin.name && p.path === plugin.path))
            throw new Error("FancyTab missing from Claude session");
          sessionId = message.session_id;
        } else if (
          message.type === "assistant" &&
          message.parent_tool_use_id === null &&
          message.request_id &&
          message.session_id === sessionId &&
          !requests.has(message.request_id)
        ) {
          requests.add(message.request_id);
          task.request({ status: "completed", sessionId, requestId: message.request_id });
        } else if (message.type === "result") {
          if (!sessionId || sessionId !== message.session_id)
            throw new Error("Missing or mismatched Claude session");
          result = message;
          break;
        }
      }
      if (!result) throw new Error("Claude exited without a result");
      const session = result.session_id;
      return {
        result,
        plugin: plugin.name,
        attribution: [...requests].map((requestId) => ({
          launchId: factory.launchId,
          sessionId: session,
          requestId,
        })),
      };
    } finally {
      release(false);
      agent.close();
    }
  } finally {
    await workerClosed;
    clearTimeout(timeout);
    task.finish({
      status: result?.subtype === "success" && !result.is_error ? "completed" : "failed",
      sessionId,
    });
    plugin.dispose();
  }
}
