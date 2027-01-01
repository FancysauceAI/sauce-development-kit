# Codex factory experiment

Start with the [factory API](../agents/README.md) to run a job. The factory calls this adapter for each `job.codex()` step.

```ts
await job.codex({ step: "review", prompt: "Review the implementation" });
```

[runCodexAgent](agent.ts) starts a local Codex App Server for one ephemeral, read-only turn. It requires the worker's approved FancyTab plugin, verifies that its two factory hooks ran and returns the launch, session, turn and response IDs alongside the result. The coordinator keeps export credentials. Both this example and the [Claude Agent SDK example](../claude-agent/README.md) use the same [factory lifecycle](../agents/hooks.ts).

## Try it offline

Use Node 22.18+, pnpm 10 and `codex` on PATH. This spike was tested with Codex CLI 0.180.0 on macOS. From the SDK root run

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter examples-codex-agent start
pnpm --filter examples-codex-agent test
```

The demo creates a disposable home and uses the Codex CLI to install a local recording plugin. [The fixture trust file](fixture/trust.toml) pins the two test commands and [their recording script](fixture/collect.mjs) for that home only. Never copy it to a real worker. A loopback Responses endpoint returns `resp_offline`. Look for `sessionStart`, `userPromptSubmit`, one launch, one response and one completed observation. The tests also accept `FACTORY_SCHEMA` pointing to a local module exporting `FactoryRunBatchSchema`.

## Preparing a real worker

Provision a dedicated home with the reviewed Node-based FancyTab Codex release. With `HOME` set to the worker home and `CODEX_HOME` set to its `.codex` directory, install the plugin from the operator's local marketplace once.

```sh
codex plugin marketplace add /absolute/path/to/marketplace
codex plugin add fancysauce-savings@your-marketplace
codex
```

Use `/hooks` in that interactive session to review the collector commands. Codex requires [separate hook trust](https://developers.openai.com/codex/hooks/#review-and-trust-hooks) after installation. Review changes again after upgrades. The wrapper never grants trust. Use a dedicated worker with its own registered collector, authorized provider and controlled configuration. Other configured plugins or system hooks may also run.

Use the coordinator's existing run ID and a unique launch ID per attempt. The child gets `SOUS_RUN_ID`, `SOUS_LAUNCH_ID`, their variable names and the factory namespace. Keep one authoritative evidence writer when integrating a scheduler that already records launches and requests.

## What the checks prove

1. Before `turn/start`, the wrapper calls `hooks/list` for the working directory and the loaded thread. In 0.180.0 the first view detected changed collector contents when the second still reported a trusted command. Both must confirm the same plugin's enabled synchronous collector commands.
2. The wrapper requires successful `hook/completed` notifications for those two plugin hooks on the root thread and turn. A runtime failure can surface after a prompt has been released. Hook completion alone cannot prove collector authorization, successful upload or billing attribution.
3. Only `rawResponse/completed` for that thread and turn supplies an exact response ID. The installed App Server protocol marks `experimentalRawEvents` as internal. This dependency needs rechecking on upgrade. Set `experimentalRawEvents: false` to exercise the fallback. A turn without response IDs keeps its session link and returns no attribution. Message IDs and token totals never substitute for response IDs.
4. The caller owns delivery and persistence. The example times out after 30 seconds. No live provider, telemetry backend or production scheduler is exercised by the demo.
