type Scope = { tenantId: string; integrationId: string; host: string };
type Step = { jobId: string; stepId: string; attempt: number };
export type Launch = Scope &
  Step & {
    launchId: string;
    provider: "claude-code" | "codex-cli";
    installId: string;
  };
export type Handoff = { integrationId: string; host: string; executionId: string };
export type Result = {
  status: "failed" | "completed";
  sessionId?: string;
  requestId?: string;
  turnId?: string;
  responseId?: string;
};
type Evidence = Launch & { v: 1; eventKey: string } & (
    | { kind: "launch" }
    | {
        kind: "request";
        sessionId: string;
        requestId?: string;
        turnId?: string;
        responseId?: string;
      }
  );
export type Observation = Step & {
  role?: "agent";
  parentStepId?: string;
  status: Result["status"];
  links: (
    | (Handoff & { kind: "handoff" })
    | { kind: "original_session"; source: string; installId: string; id: string }
  )[];
};
export type Batch = {
  events: (Scope & { v: 2; eventKey: string; observation: Observation })[];
  evidence: Evidence[];
};

export type Factory = Omit<Launch, "provider"> & { namespace: string };

export function validateFactory(factory: Factory) {
  for (const value of [factory.tenantId, factory.integrationId, factory.host, factory.installId]) {
    if (
      typeof value !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/.test(value) ||
      value.includes("://")
    )
      throw new Error("Invalid factory deployment");
  }
  for (const value of [factory.namespace, factory.jobId, factory.launchId]) {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value))
      throw new Error("Invalid factory reference");
  }
}
