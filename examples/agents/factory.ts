import type { FactoryDeployment, FactoryJob } from "@fancysauce/sdk";
import type { runClaudeAgent } from "../claude-agent/agent.ts";
import type { runCodexAgent } from "../codex-agent/agent.ts";

type Claude = Awaited<ReturnType<typeof runClaudeAgent>>["result"];
type Codex = Awaited<ReturnType<typeof runCodexAgent>>["result"];
export type Deployment = FactoryDeployment<Claude, Codex>;
export type Job = FactoryJob<Claude, Codex>;
