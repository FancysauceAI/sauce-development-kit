import { runClaudeAgent } from "../claude-agent/agent.ts";
import { runCodexAgent } from "../codex-agent/agent.ts";
import { offlineWorker as claudeWorker } from "../claude-agent/offline.ts";
import { offlineWorker as codexWorker } from "../codex-agent/offline.ts";
import type { Deployment } from "./factory.ts";
import type { FactoryReport } from "@fancysauce/sdk";
export { fancy } from "@fancysauce/sdk";

export async function offlineFactory({ trustCodex = true } = {}) {
  const claude = await claudeWorker();
  const codex = await codexWorker({ trust: trustCodex }).catch((error: unknown) => {
    claude.dispose();
    throw error;
  });
  const reports: FactoryReport[] = [];
  const deployment: Deployment = {
    tenantId: "tenant-a",
    host: "pool-1",
    namespace: "pool-1",
    claude: {
      installId: "install-claude",
      invoke: (batch, input) =>
        runClaudeAgent(batch, { ...input, pluginDir: claude.pluginDir, worker: claude.worker }),
    },
    codex: {
      installId: "install-codex",
      invoke: (batch, input) =>
        runCodexAgent(batch, { ...input, pluginId: codex.pluginId, worker: codex.worker }),
    },
    record(report) {
      reports.push(report);
    },
  };
  return {
    deployment,
    reports,
    claude,
    codex,
    dispose: () => {
      claude.dispose();
      codex.dispose();
    },
  };
}
