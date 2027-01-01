import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const name = "fancysauce-savings";
const pluginId = name + "@factory-fixture";
const fixture = join(import.meta.dirname, "fixture");

function installFixture(home: string, trust: boolean) {
  const root = join(home, "market");
  const plugin = join(root, "plugins", name);
  const codex = join(home, ".codex");
  for (const dir of [
    codex,
    join(root, ".agents/plugins"),
    join(plugin, ".codex-plugin"),
    join(plugin, "dist/agents/codex"),
  ])
    mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(root, ".agents/plugins/marketplace.json"),
    JSON.stringify({
      name: "factory-fixture",
      plugins: [
        {
          name,
          source: { source: "local", path: "./plugins/" + name },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        },
      ],
    }),
  );
  writeFileSync(
    join(plugin, ".codex-plugin/plugin.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      description: "offline fixture",
      hooks: "./hooks.json",
    }),
  );
  const hook = [
    {
      matcher: "",
      hooks: [
        { type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/dist/agents/codex/collect.mjs"' },
      ],
    },
  ];
  writeFileSync(
    join(plugin, "hooks.json"),
    JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }),
  );
  copyFileSync(join(fixture, "collect.mjs"), join(plugin, "dist/agents/codex/collect.mjs"));
  for (const args of [
    ["marketplace", "add", root],
    ["add", pluginId],
  ]) {
    execFileSync("codex", ["plugin", ...args, "--json"], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codex },
      timeout: 10000,
    });
  }
  // This static review covers only the two recording commands and this exact fixture file.
  if (trust)
    appendFileSync(
      join(codex, "config.toml"),
      "\n" + readFileSync(join(fixture, "trust.toml"), "utf8"),
    );
}

export async function offlineWorker({ trust = true } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "factory-codex-")));
  const cwd = join(home, "work");
  const model = "gpt-5.4";
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    if (req.url !== "/v1/responses" || req.method !== "POST") return res.writeHead(404).end();
    void text(req).then((body) => {
      bodies.push(body);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const item = {
        type: "message",
        id: "msg_offline",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "offline reply", annotations: [] }],
      };
      const response = {
        id: "resp_offline",
        object: "response",
        created_at: 100,
        model,
        status: "completed",
        output: [item],
        usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
      };
      const send = (type: string, data: object) =>
        res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
      send("response.created", { response: { ...response, status: "in_progress", output: [] } });
      send("response.output_item.added", {
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response });
      res.end();
    });
  });
  function dispose() {
    server.close();
    server.closeAllConnections();
    rmSync(home, { force: true, recursive: true });
  }
  try {
    mkdirSync(cwd);
    installFixture(home, trust);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Expected a loopback server");
    return {
      pluginId,
      worker: {
        home,
        cwd,
        model,
        apiKey: "offline",
        baseURL: "http://127.0.0.1:" + address.port + "/v1",
      },
      bodies,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
