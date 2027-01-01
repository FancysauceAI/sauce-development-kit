import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Batch } from "../agents/hooks.ts";
import { owner } from "../agents/usage.ts";
import { runCodexAgent } from "./agent.ts";
import { offlineWorker } from "./offline.ts";

const factory = {
  tenantId: "tenant-a",
  integrationId: "scheduler",
  host: "pool-1",
  namespace: "pool-1",
  installId: "install-1",
  jobId: "job-42",
  stepId: "review/1",
  attempt: 1,
  launchId: "launch-test-1",
};
async function setup(t: TestContext, trust = true) {
  const local = await offlineWorker({ trust });
  t.after(local.dispose);
  const batch: Batch = { events: [], evidence: [] };
  const input = {
    factory,
    worker: local.worker,
    pluginId: local.pluginId,
    prompt: "Offline test prompt",
  };
  return { ...local, batch, input, record: join(local.worker.home, "hooks.jsonl") };
}

void test("Codex runs both plugin hooks and attributes the exact Responses API call", async (t) => {
  const { input, record, bodies, batch } = await setup(t);
  const previous = process.env.FACTORY_EXPORT_TOKEN;
  process.env.FACTORY_EXPORT_TOKEN = "synthetic-parent-only";
  t.after(() => {
    if (previous === undefined) delete process.env.FACTORY_EXPORT_TOKEN;
    else process.env.FACTORY_EXPORT_TOKEN = previous;
  });
  const { hooks, plugin, attribution, result } = await runCodexAgent(batch, input);
  assert.equal(result.status, "completed");
  assert.equal(result.items.find((i) => i.type === "agentMessage")?.text, "offline reply");
  assert.equal(plugin, input.pluginId);
  assert.deepEqual(hooks, ["sessionStart", "userPromptSubmit"]);
  assert.equal(attribution.length, 1);
  const { sessionId, turnId } = attribution[0];
  assert.ok(sessionId && turnId);
  assert.equal(turnId, result.id);
  assert.deepEqual(attribution, [
    {
      sessionId,
      turnId,
      responseId: "resp_offline",
      launchId: factory.launchId,
    },
  ]);
  const records = readFileSync(record, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
  assert.deepEqual(
    records,
    ["SessionStart", "UserPromptSubmit"].map((event) => ({
      event,
      sessionId,
      namespace: factory.namespace,
      jobId: factory.jobId,
      launchId: factory.launchId,
      inheritedLabel: false,
      inheritedToken: false,
    })),
  );
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0].includes(input.prompt));
  for (const serialized of [bodies[0], JSON.stringify(batch)]) {
    assert.ok(!serialized.includes("synthetic-parent-only"));
  }
  assert.equal(batch.events[0].observation.status, "completed");
  assert.deepEqual(batch.events[0].observation.links, [
    { kind: "original_session", source: "codex-cli", installId: factory.installId, id: sessionId },
  ]);
  assert.equal(batch.evidence.length, 2);
  const call = {
    provider: "codex-cli",
    tenantId: factory.tenantId,
    installId: factory.installId,
    sessionId,
    turnId,
    responseId: "resp_offline",
  };
  assert.equal(owner(batch, call)?.jobId, factory.jobId);
  assert.equal(owner(batch, { ...call, responseId: "msg_offline" }), undefined);
  assert.equal(owner(batch, { ...call, turnId: "other" }), undefined);
  if (process.env.FACTORY_SCHEMA) {
    const contract = (await import(pathToFileURL(process.env.FACTORY_SCHEMA).href)) as {
      FactoryRunBatchSchema: { parse: (value: unknown) => unknown };
    };
    contract.FactoryRunBatchSchema.parse(batch);
  }
});

void test("without raw completions Codex keeps the session and assigns no usage", async (t) => {
  const { input, batch } = await setup(t);
  const { result, attribution } = await runCodexAgent(batch, {
    ...input,
    experimentalRawEvents: false,
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(attribution, []);
  assert.deepEqual(
    batch.evidence.map((e) => e.kind),
    ["launch"],
  );
  assert.equal(batch.events[0].observation.links[0].kind, "original_session");
});

for (const condition of ["untrusted", "modified", "missing"]) {
  void test(condition + " FancyTab hooks block the turn before any model call", async (t) => {
    const { input, batch, bodies, record } = await setup(t, condition !== "untrusted");
    if (condition === "missing") input.pluginId = "fancysauce-savings@other-marketplace";
    if (condition === "modified")
      appendFileSync(
        join(
          input.worker.home,
          ".codex/plugins/cache/factory-fixture/fancysauce-savings/1.0.0/dist/agents/codex/collect.mjs",
        ),
        "\n// changed\n",
      );
    await assert.rejects(
      runCodexAgent(batch, input),
      condition === "missing" ? /Missing or incompatible/ : new RegExp("is " + condition),
    );
    assert.deepEqual(bodies, []);
    assert.equal(existsSync(record), false);
    assert.equal(batch.events[0].observation.status, "failed");
    assert.deepEqual(
      batch.evidence.map((e) => e.kind),
      ["launch"],
    );
  });
}
