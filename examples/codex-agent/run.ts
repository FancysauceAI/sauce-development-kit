import { randomUUID } from "node:crypto";
import type { Batch } from "../agents/hooks.ts";
import { runCodexAgent } from "./agent.ts";
import { offlineWorker } from "./offline.ts";

const local = await offlineWorker();
const batch: Batch = { events: [], evidence: [] };
try {
  const { plugin, hooks, attribution, result } = await runCodexAgent(batch, {
    worker: local.worker,
    pluginId: local.pluginId,
    prompt: "Return a short greeting.",
    factory: {
      tenantId: "tenant-a",
      integrationId: "scheduler",
      host: "pool-1",
      namespace: "pool-1",
      installId: "install-1",
      jobId: "job-42",
      stepId: "review/1",
      attempt: 1,
      launchId: randomUUID(),
    },
  });
  console.log(
    JSON.stringify(
      { mode: "offline", plugin, hooks, attribution, status: result.status, batch },
      null,
      2,
    ),
  );
} finally {
  local.dispose();
}
