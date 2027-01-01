import type { Job } from "./factory.ts";

export async function draftPlan(job: Job, change: string) {
  const result = await job.claude({ step: "plan", prompt: "Draft a rollout plan for " + change });
  if (result.subtype !== "success" || result.is_error) throw new Error("No rollout plan returned");
  return result.result;
}

export async function reviewPlan(job: Job, plan: string) {
  const review = await job.codex({
    step: "review",
    prompt: "Review this rollout plan at a high level:\n" + plan,
  });
  if (review.status !== "completed") throw new Error("Review failed");
  return review;
}

export async function checkRollback(job: Job, plan: string) {
  const check = await job.claude({
    step: "rollback",
    prompt: "Identify missing rollback steps:\n" + plan,
  });
  if (check.subtype !== "success" || check.is_error) throw new Error("Rollback check failed");
  return check;
}
