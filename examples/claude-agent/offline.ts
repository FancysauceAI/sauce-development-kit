import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

export async function offlineWorker({ requestId = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "factory-worker-"));
  const pluginDir = join(home, "fixture");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(pluginDir, "dist/agents/claude-code"), { recursive: true });
  const hook = [
    {
      hooks: [
        {
          type: "command",
          command: "node",
          args: ["${CLAUDE_PLUGIN_ROOT}/dist/agents/claude-code/collect.mjs"],
        },
      ],
    },
  ];
  writeFileSync(
    join(pluginDir, ".claude-plugin/plugin.json"),
    JSON.stringify({
      name: "fancysauce-savings",
      hooks: { SessionStart: hook, UserPromptSubmit: hook },
    }),
  );
  writeFileSync(
    join(pluginDir, "dist/agents/claude-code/collect.mjs"),
    `
import {appendFileSync,readFileSync} from "node:fs";
const env=process.env;
const {hook_event_name,session_id}=JSON.parse(readFileSync(0,"utf8"));
appendFileSync(env.HOME+"/hooks.jsonl",JSON.stringify({
  hook_event_name,session_id,namespace:env.FANCYSAUCE_FACTORY_NAMESPACE,
  run:env[env.FANCYSAUCE_FACTORY_RUN_ENV],launch:env[env.FANCYSAUCE_FACTORY_LAUNCH_ENV],
  inheritedToken:"FACTORY_EXPORT_TOKEN" in env,plugin:env.CLAUDE_PLUGIN_ROOT,
  inheritedLabel:Object.values(env).includes("customer-test-private")
})+"\\n");
`,
  );
  const model = "claude-sonnet-4-6";
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    if (!req.url?.startsWith("/v1/messages")) return res.writeHead(404).end();
    if (req.url.includes("count_tokens")) return res.end('{"input_tokens":3}');
    void text(req).then((body) => {
      bodies.push(body);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        ...(requestId ? { "request-id": "req_offline" } : {}),
      });
      function send(type: string, data: object) {
        res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
      }
      send("message_start", {
        message: {
          id: "msg_offline",
          type: "message",
          model,
          role: "assistant",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 3, output_tokens: 0 },
        },
      });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "offline reply" },
      });
      send("content_block_stop", { index: 0 });
      send("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      });
      send("message_stop", {});
      res.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected a loopback server");
  return {
    pluginDir,
    worker: {
      home,
      cwd: home,
      apiKey: "offline",
      baseURL: "http://127.0.0.1:" + address.port,
      model,
    },
    bodies,
    dispose() {
      server.close();
      server.closeAllConnections();
      rmSync(home, { recursive: true, force: true });
    },
  };
}
