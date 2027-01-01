# Attributing Claude and Codex calls

The [factory](../../packages/sdk/src/factory.ts) binds a job ID to calls your application makes. Each call invokes the selected provider once and forwards its result or error. The client chooses the provider, prompts, order, concurrency, timeouts, retries, caching and persistence.

```ts
import { fancy } from "@fancysauce/sdk";

fancy.init({ apiKey: process.env.FANCYSAUCE_API_KEY!, name: "engineering-factory" });
const agents = fancy.factory(deployment);
const job = agents.job({ jobId: "job-42" });

const review = await job.codex({ step: "review", prompt: "Review the rollout plan" });
```

Use the job across ordinary functions or pass it to a short callback with `agents.run(input, work)`. The callback handle expires when the callback exits.

## Using Effect in a client

An application that already uses Effect can defer a call with [Effect.tryPromise](https://effect.website/docs/v3/getting-started/creating-effects). This example uses the application's [workflow helpers](workflow.ts) to draft a plan once and pass the result to two checks.

```ts
import { Effect } from "effect";
import { checkRollback, draftPlan, reviewPlan } from "./workflow.ts";

const checks = Effect.tryPromise(() => draftPlan(job, change)).pipe(
  Effect.flatMap((plan) =>
    Effect.all(
      {
        review: Effect.tryPromise(() => reviewPlan(job, plan)),
        rollback: Effect.tryPromise(() => checkRollback(job, plan)),
      },
      { concurrency: 2 },
    ),
  ),
);

const results = await Effect.runPromise(checks);
```

Effect is optional and lives in the client. Running the program again makes new calls. The wrapper has no result cache, retry policy or workflow runtime. Interrupting an Effect alone does not stop a running provider process. Cancellation requires support from the client and its provider adapter.

## Using an existing scheduler

Recreate the job on each worker from the scheduler's job ID. Pass through the scheduler's identifiers for the current execution.

```ts
const job = agents.job({ jobId: task.jobId });
await job.claude({
  step: task.step,
  visit: task.visit,
  attempt: task.attempt,
  launchId: task.launchId,
  prompt: task.prompt,
});
```

Visit and attempt each default to 1 on every call. An omitted launch ID gets a fresh UUID. Repeated calls with the same step name are independent. Your scheduler owns numbering, redelivery, recovery and any decision to reuse earlier outputs. Use a unique launch ID per actual execution.

## Connecting providers and reporting

Initialize the SDK once. The application supplies a deployment with tenant ID, host, namespace, a report handler and an installation ID and invocation function per provider. The SDK uses the application name as the integration ID unless the deployment specifies `integrationId`. A single tenant key can cover multiple registered hosts. See [the demo connector](offline.ts) for wiring the [Claude adapter](../claude-agent/README.md) and [Codex adapter](../codex-agent/README.md). Their plugin checks and worker settings apply to those adapters.

The wrapper awaits one call to `record(report)` per launch with evidence. Attribution contains only the launch, session and exact provider request or response identifiers. A rejected report produces a warning and preserves the original provider outcome. The client can save the report in its handler if it needs durable delivery. The wrapper never replays the call or the report.

Call `await agents.send(report.batch)` from your delivery code to post one JSON batch to `/v1/factory-runs`. It reuses the API key and base endpoint from `fancy.init()`. The server verifies the tenant key and the registration for the integration and host. An HTTP 204 signals success. Send before `fancy.shutdown()`, which invalidates existing factory and job handles. The factory never passes the SDK key to providers.

## Run the offline example

Use Node 22.18+, pnpm 10 and Codex CLI 0.180.0 on PATH. Run from the SDK root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @fancysauce/sdk build
pnpm --filter examples-agents start
pnpm --filter examples-agents start --high-risk
pnpm --filter examples-agents test
```

[The demo client](run.ts) uses promises, disposable worker homes, local recording hooks and loopback model endpoints. It drafts and reviews a plan. The high-risk option adds a parallel rollback check. The demo uses a placeholder API key and keeps reports in memory. It never calls `send`.
