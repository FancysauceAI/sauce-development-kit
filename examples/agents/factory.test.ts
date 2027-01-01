import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { launch } from "./hooks.ts";
import { fancy } from "@fancysauce/sdk";
import { offlineFactory } from "./offline.ts";
import { checkRollback, draftPlan, reviewPlan } from "./workflow.ts";

const credentials = { name: "engineering-factory", apiKey: "fs_test_offline" };
async function setup(t: TestContext, trustCodex = true) {
  const local = await offlineFactory({ trustCodex });
  t.after(() => local.dispose());
  fancy.init(credentials);
  t.after(() => fancy.shutdown());
  return { ...local, agents: fancy.factory(local.deployment) };
}

void test("one job attributes Claude and Codex calls and returns the callback result", async (t) => {
  const { agents, reports, claude, codex } = await setup(t);
  const reply = await agents.run({ jobId: "job-42" }, async (job) => {
    const build = await job.claude({ step: "build", prompt: "Implement the feature" });
    assert.equal(build.subtype, "success");
    const review = await job.codex({ step: "review", prompt: "Review the implementation" });
    return review.items.find((i) => i.type === "agentMessage")?.text;
  });
  assert.equal(reply, "offline reply");
  assert.equal(reports.length, 2);
  const [build, review] = reports;
  assert.deepEqual(
    reports.map((r) => r.batch.events[0].observation.stepId),
    ["build/1", "review/1"],
  );
  assert.deepEqual(
    reports.map((r) => r.batch.evidence[0].installId),
    ["install-claude", "install-codex"],
  );
  assert.notEqual(build.batch.evidence[0].launchId, review.batch.evidence[0].launchId);
  assert.ok(
    "requestId" in build.attribution[0] && build.attribution[0].requestId === "req_offline",
  );
  assert.ok(
    "responseId" in review.attribution[0] && review.attribution[0].responseId === "resp_offline",
  );
  for (const { batch, attribution } of reports) {
    assert.ok(!JSON.stringify(batch).includes(credentials.apiKey));
    assert.equal(attribution.length, 1);
    assert.equal(batch.events[0].observation.role, "agent");
    assert.equal(attribution[0].launchId, batch.evidence[0].launchId);
    for (const e of batch.evidence) {
      assert.equal(e.jobId, "job-42");
      assert.equal(e.integrationId, credentials.name);
      assert.equal(e.attempt, 1);
    }
    if (process.env.FACTORY_SCHEMA) {
      const contract = (await import(pathToFileURL(process.env.FACTORY_SCHEMA).href)) as {
        FactoryRunBatchSchema: { parse: (value: unknown) => unknown };
      };
      contract.FactoryRunBatchSchema.parse(batch);
    }
  }
  assert.equal(claude.bodies.length, 1);
  assert.equal(codex.bodies.length, 1);
  for (const body of [...claude.bodies, ...codex.bodies]) {
    assert.ok(!body.includes(credentials.apiKey));
  }
});

void test("identical calls run separately without inferring a retry", async (t) => {
  const { agents, reports, claude } = await setup(t);
  await agents.run({ jobId: "job-43" }, async (job) => {
    await job.claude({ step: "build", prompt: "Build" });
    await job.claude({ step: "build", prompt: "Build" });
  });
  const [first, second] = reports.map((r) => r.batch.evidence[0]);
  assert.equal(first.stepId, second.stepId);
  assert.equal(claude.bodies.length, 2);
  assert.deepEqual([first.attempt, second.attempt], [1, 1]);
  assert.notEqual(first.launchId, second.launchId);
});

void test("hook rejection reaches the caller and still records the failed launch", async (t) => {
  const { agents, reports, codex, claude } = await setup(t, false);
  await assert.rejects(
    agents.run({ jobId: "job-44" }, async (job) => {
      await job.codex({ step: "review", prompt: "Review" });
      await job.claude({ step: "merge", prompt: "Merge" });
    }),
    /untrusted/,
  );
  assert.equal(reports.length, 1);
  assert.equal(reports[0].batch.events[0].observation.status, "failed");
  assert.deepEqual(reports[0].attribution, []);
  assert.deepEqual(codex.bodies, []);
  assert.deepEqual(claude.bodies, []);
});

void test("a standalone job shares a plan and attribution across parallel helpers", async (t) => {
  const { agents, reports, claude, codex } = await setup(t);
  const job = agents.job({ jobId: "job-45" });
  const plan = await draftPlan(job, "a payment method");
  assert.equal(plan, "offline reply");
  const checks = await Promise.allSettled([reviewPlan(job, plan), checkRollback(job, plan)]);
  assert.deepEqual(
    checks.map((c) => c.status),
    ["fulfilled", "fulfilled"],
  );
  assert.ok(codex.bodies[0].includes(plan));
  assert.ok(claude.bodies[1].includes(plan));
  assert.deepEqual(reports.map((r) => r.batch.evidence[0].stepId).sort(), [
    "plan/1",
    "review/1",
    "rollback/1",
  ]);
  assert.equal(new Set(reports.map((r) => r.batch.evidence[0].launchId)).size, 3);
  for (const report of reports) {
    assert.equal(report.batch.evidence[0].jobId, "job-45");
    assert.equal(report.attribution[0].launchId, report.batch.evidence[0].launchId);
  }
});

void test("the scheduler supplies identities in any order", async (t) => {
  const { agents, reports } = await setup(t);
  const job = agents.job({ jobId: "job-46" });
  const step = { step: "build", prompt: "Revise the plan", visit: 2 };
  await job.claude({ ...step, attempt: 3, launchId: "scheduler-3" });
  await job.claude({ ...step, attempt: 2, launchId: "scheduler-2" });
  await assert.rejects(job.claude({ ...step, attempt: 0 }), /Invalid attempt/);
  assert.deepEqual(
    reports.map(({ batch }) => {
      const { stepId, attempt, launchId } = batch.evidence[0];
      return [stepId, attempt, launchId];
    }),
    [
      ["build/2", 3, "scheduler-3"],
      ["build/2", 2, "scheduler-2"],
    ],
  );
});

void test("only the caller chooses to switch providers after failure", async (t) => {
  const { agents, reports } = await setup(t, false);
  const job = agents.job({ jobId: "job-47" });
  const step = { step: "review", prompt: "Review the plan" };
  await assert.rejects(job.codex(step), /untrusted/);
  assert.equal(reports.length, 1);
  await job.claude({ ...step, attempt: 2 });
  assert.deepEqual(
    reports.map((r) => {
      const { status, attempt } = r.batch.events[0].observation;
      return [status, attempt];
    }),
    [
      ["failed", 1],
      ["completed", 2],
    ],
  );
});

void test("a callback job expires, while independently created handles remain usable", async (t) => {
  const { agents, reports } = await setup(t);
  const input = { jobId: "job-48" };
  const job = agents.job(input);
  const expired = await agents.run({ ...input, jobId: "job-49" }, async (scoped) =>
    Promise.resolve(scoped),
  );
  const step = { step: "review", prompt: "Review the plan" };
  await assert.rejects(expired.claude(step), /job has ended/);
  await job.claude(step);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].batch.evidence[0].jobId, input.jobId);
});

void test("reporting errors preserve the provider result or error without replaying work", async (t) => {
  const warning = t.mock.method(console, "warn", () => {});
  let calls = 0;
  let records = 0;
  const result = { id: "turn-1", status: "completed", items: [] };
  const failed = { id: "turn-2", status: "failed", items: [] };
  const providerError = new Error("provider unavailable");
  fancy.init(credentials);
  t.after(() => fancy.shutdown());
  const factory = fancy.factory({
    tenantId: "tenant-a",
    host: "pool-1",
    namespace: "pool-1",
    codex: {
      installId: "install-codex",
      invoke: (batch, input) => {
        calls++;
        const task = launch(batch, { ...input.factory, provider: "codex-cli" });
        task.finish({ status: input.prompt === "return" ? "completed" : "failed" });
        if (input.prompt === "throw") return Promise.reject(providerError);
        return Promise.resolve({
          result: input.prompt === "return" ? result : failed,
          attribution: [],
        });
      },
    },
    record() {
      records++;
      return Promise.reject(new Error("report sink unavailable"));
    },
  });
  const job = factory.job({ jobId: "job-50" });
  assert.equal(await job.codex({ step: "one", prompt: "return" }), result);
  assert.equal(calls, 1);
  assert.equal(records, 1);
  await assert.rejects(
    job.codex({ step: "two", prompt: "throw" }),
    (error) => error === providerError,
  );
  assert.equal(await job.codex({ step: "three", prompt: "failed" }), failed);
  assert.equal(calls, 3);
  assert.equal(records, 3);
  assert.equal(warning.mock.callCount(), 3);
});
