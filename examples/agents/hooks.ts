import type {
  Batch,
  Handoff,
  Launch,
  Observation,
  Result,
} from "../../packages/sdk/src/factory-types.ts";
export {
  validateFactory,
  type Batch,
  type Factory,
  type Result,
} from "../../packages/sdk/src/factory-types.ts";
import { createHash } from "node:crypto";

function eventKey(...parts: string[]) {
  return createHash("sha256").update(parts.join("\0")).digest("hex");
}

export function launch(batch: Batch, input: Launch & { namespace: string; role?: "agent" }) {
  const { tenantId, integrationId, host, jobId, stepId, attempt, launchId, provider, installId } =
    input;
  const scope = { tenantId, integrationId, host };
  const step = { jobId, stepId, attempt };
  const base = { v: 1 as const, ...scope, ...step, launchId, provider, installId };
  batch.evidence.push({ ...base, kind: "launch", eventKey: eventKey("launch", launchId) });
  return {
    env: {
      FANCYSAUCE_FACTORY_NAMESPACE: input.namespace,
      FANCYSAUCE_FACTORY_RUN_ENV: "SOUS_RUN_ID",
      SOUS_RUN_ID: jobId,
      FANCYSAUCE_FACTORY_LAUNCH_ENV: "SOUS_LAUNCH_ID",
      SOUS_LAUNCH_ID: launchId,
    },
    request({ sessionId, requestId, turnId, responseId }: Result) {
      if (!sessionId) return;
      if (provider === "claude-code" && requestId) {
        batch.evidence.push({
          ...base,
          kind: "request",
          eventKey: eventKey("request", launchId, requestId),
          sessionId,
          requestId,
        });
      } else if (provider === "codex-cli" && turnId && responseId) {
        batch.evidence.push({
          ...base,
          kind: "request",
          eventKey: eventKey("request", launchId, responseId),
          sessionId,
          turnId,
          responseId,
        });
      }
    },
    finish({ status, sessionId }: Result, from?: Handoff, parentStepId?: string) {
      const links: Observation["links"] = [];
      if (from) {
        links.push({
          kind: "handoff",
          integrationId: from.integrationId,
          host: from.host,
          executionId: from.executionId,
        });
      }
      if (sessionId) {
        const source =
          input.role === "agent" ? provider : provider === "claude-code" ? "claude" : "codex";
        links.push({ kind: "original_session", source, installId, id: sessionId });
      }
      batch.events.push({
        v: 2,
        ...scope,
        eventKey: eventKey("finish", launchId),
        observation: {
          ...step,
          status,
          role: input.role,
          parentStepId,
          links,
        },
      });
    },
  };
}
