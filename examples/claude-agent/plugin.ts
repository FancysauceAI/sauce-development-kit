import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const collector = "dist/agents/claude-code/collect.mjs";
const hookPath = "${CLAUDE_PLUGIN_ROOT}/" + collector;

type Manifest = {
  name?: string;
  hooks?: Record<
    string,
    { matcher?: string; hooks: { type: string; command: string; args?: string[] }[] }[]
  >;
};

// Only mount collector hooks. Desktop commands, skills and MCP servers stay out of the worker.
export function stageCollector(bundle: string) {
  const root = realpathSync(bundle);
  const { name, hooks } = JSON.parse(
    readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"),
  ) as Manifest;
  if (
    !name ||
    !/^fancysauce-savings(?:-nightly|-preview)?$/.test(name) ||
    !statSync(join(root, collector)).isFile()
  )
    throw new Error("Expected a trusted FancyTab Claude Node bundle");
  const selected: Record<string, unknown> = {};
  for (const [event, matchers] of Object.entries(hooks ?? {})) {
    if (
      matchers.some(
        (m) =>
          !m.matcher &&
          m.hooks.some(
            (h) =>
              h.type === "command" &&
              h.command === "node" &&
              h.args?.length === 1 &&
              h.args[0] === hookPath,
          ),
      )
    ) {
      selected[event] = [{ hooks: [{ type: "command", command: "node", args: [hookPath] }] }];
    }
  }
  if (!selected.SessionStart || !selected.UserPromptSubmit)
    throw new Error("Missing FancyTab factory hooks");
  const path = realpathSync(mkdtempSync(join(tmpdir(), "factory-plugin-")));
  const dispose = () => rmSync(path, { recursive: true, force: true });
  try {
    symlinkSync(join(root, "dist"), join(path, "dist"), "dir");
    mkdirSync(join(path, ".claude-plugin"));
    writeFileSync(
      join(path, ".claude-plugin/plugin.json"),
      JSON.stringify({ name, hooks: selected }),
    );
    return { path, name, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
