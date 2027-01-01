# Claude Agent SDK factory experiment

Start with the [factory API](../agents/README.md) to run a job. The factory calls this adapter for each `job.claude()` step.

```ts
await job.claude({ step: "build", prompt: "Implement the feature" });
```

A coordinator calls [runClaudeAgent](agent.ts) once per attempt. It supplies a trusted local FancyTab Claude bundle, an isolated worker home, the prompt and the factory identity. The wrapper loads the collector hooks for that invocation without installing a marketplace plugin or changing user settings.

## Try it offline

Use Node 22.18+ and pnpm 10 on macOS or Linux. From the repository root run

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter examples-claude-agent start
pnpm --filter examples-claude-agent test
```

To check the hook layout of an unpacked Node-based release, pass its directory as an argument.

```sh
pnpm --filter examples-claude-agent start /absolute/path/to/claude-plugin
```

Both demos run the pinned Claude Agent SDK and its Claude executable. A loopback Messages API returns a synthetic reply with request ID `req_offline`. A recording fixture stands in for the collector, even when using the hook map from a release. Look for `SessionStart` and `UserPromptSubmit`, one launch, one request and a completed observation. The tests also accept `FACTORY_SCHEMA` pointing to a local module exporting `FactoryRunBatchSchema`.

## Adapter internals

Use the scheduler's existing run and launch IDs. A retry gets a fresh launch ID. The [lifecycle hook](../agents/hooks.ts) exports the namespace and two references through `SOUS_RUN_ID` and `SOUS_LAUNCH_ID` with the matching environment variable names. Pass the worker's registered installation ID. The coordinator keeps export credentials. Only the worker's provider key and a small set of runtime and correlation variables enter Claude's environment.

1. [Stage the plugin](plugin.ts) in a temporary directory with only the supported Node collector hook registrations and a link to its distribution. The bundle is executable code. Provision it from a trusted source. The layout check does not authenticate the release.
2. Start Claude and wait for `initializationResult().plugins_applied === true` before yielding the prompt. Once the session starts, check the reported plugin name and path. The latter check happens after releasing the prompt.
3. Record each distinct top-level assistant `request_id` for that session. A message ID or session alone cannot establish request ownership. The wrapper returns the launch, session and request IDs with the result. The caller owns persistence and delivery.
4. Record completion or failure for each launched attempt and remove the temporary plugin. Invalid bundles fail before launch.

This example limits Claude to one turn, no tools, no persisted session and a 30-second timeout. The programmatic call uses the real collector and provider when supplied a real bundle and provider configuration. A plugin acknowledgement confirms loading only. Collector authorization, transcript-dependent usage capture, ingestion and billing attribution still need a live integration test. For a scheduler that already exports evidence, keep one authoritative writer to avoid double counting.

For Codex workers, see the [Codex App Server example](../codex-agent/README.md) and its hook review requirements.
