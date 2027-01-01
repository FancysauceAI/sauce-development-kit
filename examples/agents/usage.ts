import type { Batch } from "./hooks.ts";

type Call = {
  tenantId: string;
  provider: string;
  sessionId: string;
  installId?: string;
  requestId?: string;
  turnId?: string;
  responseId?: string;
};

export function owner({ evidence }: Batch, call: Call) {
  const matches = evidence.filter((r) => {
    if (
      r.kind !== "request" ||
      r.tenantId !== call.tenantId ||
      r.provider !== call.provider ||
      r.sessionId !== call.sessionId
    )
      return false;
    if (r.provider === "claude-code") {
      if (!r.requestId || r.requestId !== call.requestId || r.installId !== call.installId)
        return false;
    } else {
      if (
        !r.turnId ||
        !r.responseId ||
        r.responseId !== call.responseId ||
        (call.installId !== undefined && r.installId !== call.installId) ||
        (call.turnId !== undefined && r.turnId !== call.turnId)
      )
        return false;
    }
    return evidence.some(
      (l) =>
        l.kind === "launch" &&
        l.tenantId === r.tenantId &&
        l.integrationId === r.integrationId &&
        l.host === r.host &&
        l.jobId === r.jobId &&
        l.stepId === r.stepId &&
        l.attempt === r.attempt &&
        l.launchId === r.launchId &&
        l.provider === r.provider &&
        l.installId === r.installId,
    );
  });
  if (matches.length !== 1) return undefined;
  const { tenantId, integrationId, host, jobId, stepId, attempt } = matches[0];
  return { tenantId, integrationId, host, jobId, stepId, attempt };
}
