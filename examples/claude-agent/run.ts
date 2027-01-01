import { randomUUID } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runClaudeAgent } from "./agent.ts";
import { stageCollector } from "./plugin.ts";
import { offlineWorker } from "./offline.ts";
import type { Batch } from "../agents/hooks.ts";

const local = await offlineWorker();
const batch: Batch = { events: [], evidence: [] };
try {
  const bundle = process.argv[2];
  if (bundle) {
    // Exercise the release hook map with the recording fixture, keeping the real collector offline.
    const staged = stageCollector(bundle);
    try {
      const manifest = ".claude-plugin/plugin.json";
      copyFileSync(join(staged.path, manifest), join(local.pluginDir, manifest));
    } finally {
      staged.dispose();
    }
  }
  const { plugin, attribution, result } = await runClaudeAgent(batch, {
    worker: local.worker,
    pluginDir: local.pluginDir,
    prompt: "Return a short greeting.",
    factory: {
      tenantId: "tenant-a",
      integrationId: "scheduler",
      host: "pool-1",
      namespace: "pool-1",
      installId: "install-1",
      jobId: "job-42",
      stepId: "build/1",
      attempt: 1,
      launchId: randomUUID(),
    },
  });
  const hooks = readFileSync(join(local.worker.home, "hooks.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const { hook_event_name } = JSON.parse(line) as { hook_event_name: string };
      return hook_event_name;
    });
  console.log(
    JSON.stringify(
      { mode: "offline", plugin, hooks, attribution, status: result.subtype, batch },
      null,
      2,
    ),
  );
} finally {
  local.dispose();
}
