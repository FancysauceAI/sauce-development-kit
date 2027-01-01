import { randomUUID } from "node:crypto";
import type { ResolvedConfig } from "./config.js";
import { validateFactory, type Batch, type Factory } from "./factory-types.js";

export type JobInput = { jobId: string };
type Step = { step: string; prompt: string; visit?: number; attempt?: number; launchId?: string };

export type FactoryReport = {
  batch: Batch;
  attribution: Array<
    { launchId: string; sessionId: string } & (
      { requestId: string } | { turnId: string; responseId: string }
    )
  >;
};

type Provider<R> = {
  installId: string;
  invoke: (
    batch: Batch,
    input: { factory: Factory; prompt: string },
  ) => Promise<{ result: R; attribution: FactoryReport["attribution"] }>;
};
export type FactoryDeployment<C, X> = Pick<Factory, "tenantId" | "host" | "namespace"> & {
  integrationId?: string;
  claude?: Provider<C>;
  codex?: Provider<X>;
  record: (report: FactoryReport) => void | Promise<void>;
};
export type FactoryJob<C, X> = {
  claude: (step: Step) => Promise<C>;
  codex: (step: Step) => Promise<X>;
};

export function bindFactory<C, X>(
  current: () => ResolvedConfig | undefined,
  deployment: FactoryDeployment<C, X>,
) {
  const cfg = current();
  if (!cfg) throw new Error("fancy.factory(): call fancy.init() first");
  const name = deployment.integrationId ?? cfg.name;
  if (!name) throw new Error("fancy.factory(): supply integrationId or initialize with name");
  const check = () => {
    if (current() !== cfg) throw new Error("Factory has shut down");
  };
  const open = (input: JobInput) => {
    check();
    return createJob(deployment, name, input, check);
  };
  return {
    job(input: JobInput) {
      return open(input).job;
    },
    async run<T>(input: JobInput, work: (job: FactoryJob<C, X>) => Promise<T>) {
      const { job, close } = open(input);
      try {
        return await work(job);
      } finally {
        close();
      }
    },
    async send({ events, evidence }: Batch) {
      check();
      const response = await fetch(cfg.endpoint + "/v1/factory-runs", {
        method: "POST",
        headers: { Authorization: "Bearer " + cfg.apiKey, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ events, evidence }),
      });
      await response.body?.cancel();
      if (response.status !== 204)
        throw new Error("Factory delivery failed (HTTP " + response.status + ")");
    },
  };
}

function createJob<C, X>(
  { tenantId, host, namespace, claude, codex, record }: FactoryDeployment<C, X>,
  name: string,
  { jobId }: JobInput,
  check: () => void,
) {
  let active = true;
  async function invoke<R>(
    provider: Provider<R> | undefined,
    { step, prompt, visit = 1, attempt = 1, launchId = randomUUID() }: Step,
  ): Promise<R> {
    check();
    if (!active) throw new Error("The job has ended");
    if (!provider) throw new Error("Agent provider is not configured");
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(step)) throw new Error("Invalid step name");
    if (!Number.isSafeInteger(visit) || visit < 1) throw new Error("Invalid visit number");
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("Invalid attempt number");
    const factory = {
      tenantId,
      host,
      namespace,
      integrationId: name,
      installId: provider.installId,
      jobId,
      stepId: step + "/" + visit,
      attempt,
      launchId,
    };
    validateFactory(factory);
    const report: FactoryReport = { batch: { events: [], evidence: [] }, attribution: [] };
    try {
      const output = await provider.invoke(report.batch, {
        factory,
        prompt,
      });
      report.attribution = output.attribution;
      return output.result;
    } finally {
      if (report.batch.evidence.length) {
        try {
          await record(report);
        } catch {
          // A reporting failure must not turn a completed provider call into a failed one.
          console.warn("[fancysauce] Could not record attribution for launch " + launchId);
        }
      }
    }
  }
  const job: FactoryJob<C, X> = {
    claude: (step) => invoke(claude, step),
    codex: (step) => invoke(codex, step),
  };
  return {
    job,
    close: () => {
      active = false;
    },
  };
}
