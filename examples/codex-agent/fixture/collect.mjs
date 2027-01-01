import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";

/** @type {unknown} */
const input = JSON.parse(readFileSync(0, "utf8"));
if (
  !input ||
  typeof input !== "object" ||
  !("hook_event_name" in input) ||
  !("session_id" in input)
)
  throw Error("Invalid hook payload");
const record = {
  event: input.hook_event_name,
  sessionId: input.session_id,
  namespace: env.FANCYSAUCE_FACTORY_NAMESPACE,
  jobId: env[env.FANCYSAUCE_FACTORY_RUN_ENV ?? ""],
  launchId: env[env.FANCYSAUCE_FACTORY_LAUNCH_ENV ?? ""],
  inheritedToken: "FACTORY_EXPORT_TOKEN" in env,
  inheritedLabel: Object.values(env).includes("customer-test-private"),
};
appendFileSync(join(env.HOME, "hooks.jsonl"), JSON.stringify(record) + "\n");
