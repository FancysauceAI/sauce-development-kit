import { query } from "@anthropic-ai/claude-agent-sdk";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Batch } from "../agents/hooks.ts";
import { owner } from "../agents/usage.ts";
import { runClaudeAgent } from "./agent.ts";
import { offlineWorker } from "./offline.ts";

const factory = {
  tenantId: "tenant-a",
  integrationId: "scheduler",
  host: "pool-1",
  namespace: "pool-1",
  installId: "install-1",
  jobId: "job-42",
  stepId: "build/1",
  attempt: 1,
  launchId: "launch-test-1",
};
async function setup(t: TestContext, requestId = true) {
  const local = await offlineWorker({ requestId });
  t.after(() => local.dispose());
  const batch: Batch = { events: [], evidence: [] };
  const input = {
    pluginDir: local.pluginDir,
    worker: local.worker,
    factory,
    prompt: "Test prompt",
  };
  return { ...local, input, batch };
}

void test("a real Claude worker loads the per-run plugin and attributes its root request", async (t) => {
  const { input, batch, bodies, worker } = await setup(t);
  const previous = process.env.FACTORY_EXPORT_TOKEN;
  process.env.FACTORY_EXPORT_TOKEN = "synthetic-parent-only";
  t.after(() => {
    if (previous === undefined) delete process.env.FACTORY_EXPORT_TOKEN;
    else process.env.FACTORY_EXPORT_TOKEN = previous;
  });
  const { result, attribution, plugin } = await runClaudeAgent(batch, input);
  assert.equal(result.subtype, "success");
  assert.equal(plugin, "fancysauce-savings");
  const sessionId = result.session_id;
  const lines = readFileSync(join(worker.home, "hooks.jsonl"), "utf8").trim().split("\n");
  const events = lines.map(
    (line) => JSON.parse(line) as { hook_event_name: string; plugin: string },
  );
  assert.deepEqual(events.map((e) => e.hook_event_name).sort(), [
    "SessionStart",
    "UserPromptSubmit",
  ]);
  for (const e of events) {
    assert.deepEqual(e, {
      hook_event_name: e.hook_event_name,
      plugin: e.plugin,
      session_id: sessionId,
      namespace: factory.namespace,
      run: factory.jobId,
      launch: factory.launchId,
      inheritedToken: false,
      inheritedLabel: false,
    });
    assert.equal(existsSync(e.plugin), false);
  }
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0].includes(input.prompt));
  for (const serialized of [bodies[0], JSON.stringify(batch)]) {
    assert.ok(!serialized.includes("synthetic-parent-only"));
  }
  assert.deepEqual(attribution, [
    {
      launchId: factory.launchId,
      sessionId,
      requestId: "req_offline",
    },
  ]);
  assert.equal(batch.events[0].observation.status, "completed");
  assert.deepEqual(batch.events[0].observation.links, [
    {
      kind: "original_session",
      source: "claude-code",
      installId: factory.installId,
      id: sessionId,
    },
  ]);
  assert.equal(batch.evidence.length, 2);
  const call = {
    provider: "claude-code",
    tenantId: factory.tenantId,
    sessionId,
    installId: factory.installId,
    requestId: "req_offline",
  };
  assert.equal(owner(batch, call)?.jobId, factory.jobId);
  assert.equal(owner(batch, { ...call, requestId: "msg_offline" }), undefined);
  if (process.env.FACTORY_SCHEMA) {
    const contract = (await import(pathToFileURL(process.env.FACTORY_SCHEMA).href)) as {
      FactoryRunBatchSchema: { parse: (value: unknown) => unknown };
    };
    contract.FactoryRunBatchSchema.parse(batch);
  }
});

void test("a session and a message ID alone leave usage unassigned", async (t) => {
  const { input, batch } = await setup(t, false);
  const { result, attribution } = await runClaudeAgent(batch, input);
  assert.equal(result.subtype, "success");
  assert.deepEqual(attribution, []);
  assert.deepEqual(
    batch.evidence.map((r) => r.kind),
    ["launch"],
  );
  assert.equal(batch.events[0].observation.links[0].kind, "original_session");
});

void test("a negative plugin acknowledgement withholds the prompt and finishes as failed", async (t) => {
  const { input, batch, bodies } = await setup(t);
  await assert.rejects(
    runClaudeAgent(batch, input, (params) => {
      const agent = query(params);
      const initialize = agent.initializationResult.bind(agent);
      agent.initializationResult = async () => ({
        ...(await initialize()),
        plugins_applied: false,
      });
      return agent;
    }),
    /did not confirm/,
  );
  assert.deepEqual(bodies, []);
  assert.deepEqual(
    batch.evidence.map((r) => r.kind),
    ["launch"],
  );
  assert.equal(batch.events[0].observation.status, "failed");
});

void test("incompatible bundles and invalid factory references fail before launch", async (t) => {
  const { input, batch, bodies } = await setup(t);
  await assert.rejects(
    runClaudeAgent(batch, { ...input, factory: { ...factory, jobId: "bad job" } }),
    /Invalid factory/,
  );
  writeFileSync(
    join(input.pluginDir, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: "fancysauce-savings", hooks: {} }),
  );
  await assert.rejects(runClaudeAgent(batch, input), /Missing FancyTab/);
  assert.deepEqual(batch, { events: [], evidence: [] });
  assert.deepEqual(bodies, []);
});
