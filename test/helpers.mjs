import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { paths } from "../src/paths.mjs";
import { init } from "../src/workflow.mjs";
import { run } from "../src/cli.mjs";

export const BIN = fileURLToPath(new URL("../bin/agent-workflow.mjs", import.meta.url));
export const WHEN = new Date("2026-12-11T09:30:00Z");

/** A fresh project folder with agent-work/ inside. Removed after the test. */
export async function project(t, { setup = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "awk-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = paths(root);
  if (setup) await init(p);
  return p;
}

/** Run the CLI in this process and capture what it prints. */
export async function cli(root, argv, env = {}) {
  let out = "";
  let err = "";
  const code = await run(argv, {
    cwd: root,
    env: { AGENT_WORKFLOW_NOW: "2026-12-11T09:30:00Z", ...env },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err };
}

/** Run the real binary as a separate process. */
export function spawnCli(root, argv, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...argv], { cwd: root, env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
  });
}
