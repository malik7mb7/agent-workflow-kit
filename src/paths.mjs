// Where the shared files live.

import { existsSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";

export const WORK_DIR = "agent-work";

/** Find the project root: the nearest folder (from start upwards) that has agent-work/. */
export function findRoot(start = process.cwd()) {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, WORK_DIR);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

export function paths(root) {
  const work = join(root, WORK_DIR);
  return {
    root,
    work,
    readme: join(work, "README.md"),
    handoff: join(work, "HANDOFF.md"),
    handoffArchive: join(work, "archive", "HANDOFF-archive.md"),
    memory: join(work, "MEMORY.md"),
    schedule: join(work, "SCHEDULE.md"),
    board: join(work, "BOARD.md"),
    tasks: join(work, "tasks"),
    agentsMd: join(root, "AGENTS.md"),
  };
}

export function hasWorkDir(root) {
  return existsSync(join(root, WORK_DIR));
}
