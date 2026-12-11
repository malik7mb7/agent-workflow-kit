// Setup, status and checks for the whole agent-work/ folder.

import { mkdirSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { relPath } from "./util.mjs";
import { readText, updateFile, createExclusive, lockIsStale, WorkflowError, STALE_MS } from "./fsx.mjs";
import { findSecrets } from "./secrets.mjs";
import { handoffTemplate, readHandoff, splitEntries } from "./handoff.mjs";
import { memoryTemplate, listFacts, MEMORY_LINE_LIMIT, countLines } from "./memory.mjs";
import { scheduleTemplate, parseSchedule, slotsFor } from "./schedule.mjs";
import { listTasks, validateTasks, writeBoard, readyTasks, renderBoard, STATUSES } from "./tasks.mjs";

export const AGENTS_START = "<!-- agent-workflow-kit:start -->";
export const AGENTS_END = "<!-- agent-workflow-kit:end -->";

export function agentsBlock() {
  return [
    AGENTS_START,
    "## Shared work between agents",
    "",
    "Several agents work on this project. They share their work in `agent-work/`:",
    "",
    "- Before you start: read the top entry of `agent-work/HANDOFF.md` and all of `agent-work/MEMORY.md`.",
    "- Claim a task before you work on it (`agent-workflow task next --agent <your-name> --claim`). Never work on a task another agent owns.",
    "- Before you stop: move your task on, and add a handoff entry (`agent-workflow handoff write`).",
    "- Never write passwords, keys or tokens into these files.",
    "",
    "The full rules are in `agent-work/README.md`.",
    AGENTS_END,
  ].join("\n");
}

export function protocolText() {
  return `# How agents share work here

This folder is shared by every coding agent and every person working on this project.
All files are plain Markdown: you can read and edit them without any tool.
If the \`agent-workflow\` command is available, use it to change these files. It locks each
file while it writes, so two agents working at the same time never overwrite each other.

## Files

| File | What it holds | Who writes it |
|---|---|---|
| \`HANDOFF.md\` | What each session did and what comes next, newest first | Each agent, at the end of a session |
| \`MEMORY.md\` | Short facts every agent needs, one line each, by topic | Any agent that learns something lasting |
| \`tasks/T-0001-*.md\` | One file per task: status, owner, priority, dependencies, notes | Agents, through \`agent-workflow task\` |
| \`BOARD.md\` | Overview of all tasks, generated from \`tasks/\` | The tool only. Do not edit it |
| \`SCHEDULE.md\` | Recurring work: time, days, agent, what | People, or \`agent-workflow schedule add\` |

## Start of a session

1. Read the top entry of \`HANDOFF.md\` (\`agent-workflow handoff read\`).
2. Read \`MEMORY.md\`.
3. Take one task: \`agent-workflow task next --agent <your-name> --claim\`.
   If you continue a task you already own, the same command shows it.

## While you work

- Work only on tasks you own. If a task is owned by another agent, leave it.
- Add a note to your task when you decide something: \`agent-workflow task note T-0001 "..." --agent <your-name>\`.
- When you learn a lasting fact (a command, a rule, a trap), add it to memory:
  \`agent-workflow memory add "..." --topic Build --agent <your-name>\`.
- If you are stuck, move the task to \`blocked\` and say why in a note.

## End of a session

1. Move your task: \`agent-workflow task move T-0001 review --agent <your-name>\` (or \`done\`, or release it).
2. Write a handoff entry:
   \`agent-workflow handoff write --agent <your-name> --summary "..." --done "..." --next "..."\`.

## Rules

- One owner per task. Task statuses: \`todo\`, \`doing\`, \`blocked\`, \`review\`, \`done\`.
- Never write passwords, API keys, tokens or private keys into any file here. The tool refuses them.
  Write where the secret is kept (for example "the deploy key is in the team password manager"), never the secret.
- Editing by hand is fine when no agent is writing at the same moment. Keep the format, then run
  \`agent-workflow check\` to find mistakes and \`agent-workflow board\` to refresh \`BOARD.md\`.
`;
}

/** Create agent-work/ and its files. Existing files are never overwritten. */
export async function init(p, { agentsMd = false } = {}) {
  const created = [];
  mkdirSync(p.tasks, { recursive: true });
  const files = [
    [p.readme, protocolText()],
    [p.handoff, handoffTemplate()],
    [p.memory, memoryTemplate()],
    [p.schedule, scheduleTemplate()],
  ];
  for (const [file, text] of files) {
    if (createExclusive(file, text)) created.push(relPath(p.root, file));
  }
  const boardExisted = existsSync(p.board);
  await writeBoard(p);
  if (!boardExisted) created.push(relPath(p.root, p.board));
  let agentsChange = null;
  if (agentsMd) {
    await updateFile(p.agentsMd, (text) => {
      const block = agentsBlock();
      const starts = text.split(AGENTS_START).length - 1;
      const ends = text.split(AGENTS_END).length - 1;
      const start = text.indexOf(AGENTS_START);
      const end = text.indexOf(AGENTS_END);
      // Replace only one complete, ordered pair of markers. Anything else could delete
      // text the user wrote, so it is refused and the file is left alone.
      if (starts > 1 || ends > 1 || (starts === 1) !== (ends === 1) || (starts === 1 && end < start)) {
        throw new WorkflowError(
          `AGENTS.md has ${starts} start and ${ends} end marker(s) for the agent-workflow-kit section, not one pair in order. Fix the markers by hand (or remove them), then run init --agents-md again. AGENTS.md was not changed.`,
        );
      }
      if (starts === 1) {
        const next = text.slice(0, start) + block + text.slice(end + AGENTS_END.length);
        agentsChange = next === text ? "unchanged" : "updated";
        return next;
      }
      agentsChange = text ? "added" : "created";
      return text ? `${text.replace(/\s+$/, "")}\n\n${block}\n` : `# AGENTS.md\n\n${block}\n`;
    });
  }
  return { created, agentsChange };
}

function agentWorkFiles(p) {
  const out = [p.readme, p.handoff, p.memory, p.schedule, p.board, p.handoffArchive].filter((f) => existsSync(f));
  if (existsSync(p.tasks)) {
    for (const f of readdirSync(p.tasks)) if (f.endsWith(".md")) out.push(join(p.tasks, f));
  }
  return out;
}

function leftovers(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...leftovers(full));
    else if (/\.(lock|break|tmp)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Look for secrets, format mistakes and stale locks. Returns { problems, warnings }. */
export function check(p, { staleMs = STALE_MS } = {}) {
  const problems = [];
  const warnings = [];
  const rel = (f) => relPath(p.root, f);
  if (!existsSync(p.work)) return { problems: ["agent-work/ does not exist. Run: agent-workflow init"], warnings };
  for (const file of agentWorkFiles(p)) {
    for (const s of findSecrets(readText(file))) problems.push(`${rel(file)}:${s.line}:${s.column} looks like a ${s.kind}`);
  }
  problems.push(...validateTasks(p));
  for (const row of parseSchedule(readText(p.schedule))) {
    if (row.error) problems.push(`${rel(p.schedule)}:${row.line}: ${row.error}`);
  }
  const lines = countLines(readText(p.memory));
  if (lines > MEMORY_LINE_LIMIT) warnings.push(`MEMORY.md has ${lines} lines. Claude Code loads only the first ${MEMORY_LINE_LIMIT} lines of its own memory; keep shared memory short too.`);
  for (const file of leftovers(p.work)) {
    if (file.endsWith(".lock")) {
      if (lockIsStale(file, staleMs).stale) warnings.push(`${rel(file)} is an old lock. If no agent is running, delete it.`);
    } else {
      // A temp or guard file left by a process that was stopped mid-write.
      let age = 0;
      try { age = Date.now() - statSync(file).mtimeMs; } catch {}
      if (age > staleMs) warnings.push(`${rel(file)} was left by an interrupted write. If no agent is running, delete it.`);
    }
  }
  const board = readText(p.board);
  if (board) {
    // BOARD.md is generated; report when it no longer matches the task files.
    if (renderBoard(p) !== board) warnings.push("BOARD.md is out of date. Run: agent-workflow board");
  }
  return { problems, warnings };
}

/** A short overview of the whole folder. */
export function status(p, { date = new Date() } = {}) {
  const tasks = listTasks(p);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length]));
  const doing = tasks.filter((t) => t.status === "doing").map((t) => ({ id: t.id, title: t.title, owner: t.owner }));
  const latest = readHandoff(p, { count: 1 })[0] || "";
  const { entries } = splitEntries(readText(p.handoff));
  return {
    tasks: counts,
    ready: readyTasks(p).length,
    doing,
    handoff: { entries: entries.length, latest: latest ? latest.split("\n")[0].replace(/^##\s*/, "") : "" },
    memory: { facts: listFacts(readText(p.memory)).length },
    today: slotsFor(p, date).map(({ time, agent, what }) => ({ time, agent, what })),
  };
}
