import { fancy, offlineFactory } from "./offline.ts";
import { checkRollback, draftPlan, reviewPlan } from "./workflow.ts";

const { deployment, reports, dispose } = await offlineFactory();
try {
  fancy.init({ apiKey: "fs_test_offline", name: "engineering-factory" });
  const agents = fancy.factory(deployment);
  const job = agents.job({ jobId: "job-42" });

  const plan = await draftPlan(job, "a new payment method");
  const checks: Promise<unknown>[] = [reviewPlan(job, plan)];
  if (process.argv.includes("--high-risk")) checks.push(checkRollback(job, plan));
  const results = await Promise.allSettled(checks);
  console.log(JSON.stringify({ mode: "offline", reports }, null, 2));
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
} finally {
  dispose();
  await fancy.shutdown();
}
