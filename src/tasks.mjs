// The task board: one Markdown file per task in agent-work/tasks/, and a generated BOARD.md.

import { readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { readText, atomicWrite, withLock, updateFile, WorkflowError, EXIT } from "./fsx.mjs";
import { isoStamp, shortStamp, slugify, oneLine, refuseSecrets, checkAgent, relPath } from "./util.mjs";

export const STATUSES = ["todo", "doing", "blocked", "review", "done"];
export const PRIORITIES = ["high", "normal", "low"];
const STATUS_TITLES = { todo: "To do", doing: "Doing", blocked: "Blocked", review: "Review", done: "Done" };
const FIELD_ORDER = ["status", "owner", "priority", "depends", "tags", "source", "created", "updated", "rev"];
const ID_RE = /^T-(\d{4,})$/;
const FILE_RE = /^(T-\d{4,})(?:-[^/\\]*)?\.md$/;

export function normalizeId(id) {
  const m = String(id ?? "").trim().match(/^(?:T-?)?(\d+)$/i);
  if (!m) throw new WorkflowError(`"${id}" is not a task id. Use T-0001 or 1.`, EXIT.USAGE);
  return `T-${String(Number(m[1])).padStart(4, "0")}`;
}

const none = (v) => (!v || v === "-" ? "" : v);
const splitList = (v) => none(v).split(",").map((s) => s.trim()).filter(Boolean);

/**
 * Parse a task file. Unknown fields are kept, and the free text below the fields is kept
 * exactly as written (only notes are ever appended to it).
 */
export function parseTask(text, file = "") {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  let i = lines.findIndex((l) => l.trim());
  const head = i === -1 ? null : lines[i].match(/^#\s+(T-\d+)\s*[:·-]?\s*(.*)$/);
  if (!head) throw new WorkflowError(`${file ? basename(file) : "task"}: the first line must be "# T-0001: Title".`);
  const fields = {};
  const order = [];
  i++;
  while (i < lines.length && !lines[i].trim()) i++;
  // The field block: "key: value" lines right below the title, starting with a known field.
  // Any other block is ordinary text (for example "Context: see the issue") and stays in the body.
  let j = i;
  const block = [];
  for (; j < lines.length; j++) {
    const m = lines[j].match(/^([a-z][a-z0-9_-]*):[ \t]*(.*?)\s*$/i);
    if (!m) break;
    block.push(m);
  }
  if (block.length && FIELD_ORDER.includes(block[0][1].toLowerCase())) {
    for (const m of block) {
      const key = m[1].toLowerCase();
      if (!(key in fields)) order.push(key);
      fields[key] = m[2];
    }
    i = j;
    while (i < lines.length && !lines[i].trim()) i++;
  }
  const rest = lines.slice(i).join("\n");
  const body = rest.replace(/\s+$/, "");
  return {
    id: normalizeId(head[1]),
    title: head[2].trim(),
    status: (fields.status || "todo").toLowerCase(),
    owner: none(fields.owner),
    priority: (none(fields.priority) || "normal").toLowerCase(),
    depends: splitList(fields.depends),
    tags: splitList(fields.tags),
    source: none(fields.source),
    created: none(fields.created),
    updated: none(fields.updated),
    rev: Number.parseInt(fields.rev, 10) || 1,
    extra: Object.fromEntries(order.filter((k) => !FIELD_ORDER.includes(k)).map((k) => [k, fields[k]])),
    body,
    bodyTail: rest.slice(body.length) || "\n",
    file,
  };
}

/** Read a task file and make sure the id in its first line matches its file name. */
export function readTaskFile(file) {
  const t = parseTask(readText(file), file);
  const fromName = basename(file).match(FILE_RE)?.[1];
  if (fromName && normalizeId(fromName) !== t.id) {
    throw new WorkflowError(`${basename(file)}: the first line says ${t.id}, but the file name says ${fromName}. Make them match.`);
  }
  return t;
}

export function serializeTask(t) {
  const values = {
    status: t.status,
    owner: t.owner || "-",
    priority: t.priority,
    depends: t.depends.length ? t.depends.join(", ") : "-",
    tags: t.tags.length ? t.tags.join(", ") : "-",
    source: t.source || "-",
    created: t.created,
    updated: t.updated,
    rev: String(t.rev),
  };
  const out = [`# ${t.id}: ${t.title}`, ""];
  for (const k of FIELD_ORDER) out.push(`${k}: ${values[k]}`);
  for (const [k, v] of Object.entries(t.extra || {})) out.push(`${k}: ${v}`);
  const head = out.join("\n");
  return t.body ? `${head}\n\n${t.body}${t.bodyTail && /\n/.test(t.bodyTail) ? t.bodyTail : "\n"}` : `${head}\n`;
}

function taskFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => FILE_RE.test(f)).sort();
}

/** Every task, sorted by id. Files that cannot be parsed are returned in `broken`. */
export function loadTasks(p) {
  const tasks = [];
  const broken = [];
  for (const f of taskFiles(p.tasks)) {
    const file = join(p.tasks, f);
    try {
      tasks.push(readTaskFile(file));
    } catch (err) {
      broken.push({ file, message: err.message });
    }
  }
  tasks.sort((a, b) => idNumber(a.id) - idNumber(b.id));
  return { tasks, broken };
}

export const listTasks = (p) => loadTasks(p).tasks;

function idNumber(id) {
  return Number((id.match(ID_RE) || [])[1] || 0);
}

export function findTaskFile(p, id) {
  const want = normalizeId(id);
  const match = taskFiles(p.tasks).filter((f) => f.match(FILE_RE)[1] === want);
  if (!match.length) throw new WorkflowError(`Task ${want} not found.`);
  if (match.length > 1) throw new WorkflowError(`Two files claim ${want}: ${match.join(", ")}. Rename one.`);
  return join(p.tasks, match[0]);
}

export function getTask(p, id) {
  return readTaskFile(findTaskFile(p, id));
}

function checkPriority(priority) {
  const p = String(priority || "normal").toLowerCase();
  if (!PRIORITIES.includes(p)) throw new WorkflowError(`Priority must be one of: ${PRIORITIES.join(", ")}.`, EXIT.USAGE);
  return p;
}

function checkStatus(status) {
  const s = String(status || "").toLowerCase();
  if (!STATUSES.includes(s)) throw new WorkflowError(`Status must be one of: ${STATUSES.join(", ")}.`, EXIT.USAGE);
  return s;
}

/** Add a task. The id is reserved under a lock, so two agents never get the same id. */
export async function addTask(p, { title, priority, depends = [], tags = [], note = "", body = "", source = "", agent = "", when = new Date(), board = true }) {
  const clean = oneLine(title, "Title");
  if (!clean) throw new WorkflowError("A task needs a title.", EXIT.USAGE);
  refuseSecrets([clean, note, body, tags.join(" ")].join("\n"), "task");
  const deps = depends.map(normalizeId);
  const cleanTags = tags.map((t) => slugify(t, 30));
  const task = await withLock(join(p.tasks, ".add"), async () => {
    const existing = taskFiles(p.tasks).map((f) => idNumber(f.match(FILE_RE)[1]));
    const missing = deps.filter((d) => !existing.includes(idNumber(d)));
    if (missing.length) throw new WorkflowError(`Unknown task in --depends: ${missing.join(", ")}.`, EXIT.USAGE);
    let n = existing.length ? Math.max(...existing) + 1 : 1;
    for (;;) {
      const id = `T-${String(n).padStart(4, "0")}`;
      const file = join(p.tasks, `${id}-${slugify(clean)}.md`);
      const t = {
        id, title: clean, status: "todo", owner: "", priority: checkPriority(priority), depends: deps, tags: cleanTags,
        source, created: isoStamp(when), updated: isoStamp(when), rev: 1, extra: {}, file,
        bodyTail: "\n",
        body: [body.trim(), note ? `## Notes\n\n- ${shortStamp(when)}${agent ? ` · ${agent}` : ""}: ${oneLine(note, "Note")}` : ""].filter(Boolean).join("\n\n"),
      };
      // Every adder holds the same lock, so checking and then writing is safe.
      // The atomic write means readers never see a half-written task file.
      if (taskFiles(p.tasks).some((f) => f.match(FILE_RE)[1] === id)) {
        n++;
        continue;
      }
      await atomicWrite(file, serializeTask(t));
      return t;
    }
  }, { agent });
  if (board) await writeBoard(p);
  return task;
}

/**
 * Change one task under its lock. `change(task)` edits the task in place.
 * expectRev makes the change fail if someone else changed the task since you read it.
 */
export async function updateTask(p, id, change, { agent = "", expectRev, when = new Date(), board = true } = {}) {
  const file = findTaskFile(p, id);
  const result = await updateFile(file, async (text) => {
    const task = parseTask(text, file);
    const fromName = basename(file).match(FILE_RE)?.[1];
    if (fromName && normalizeId(fromName) !== task.id) {
      throw new WorkflowError(`${basename(file)}: the first line says ${task.id}, but the file name says ${fromName}. Make them match.`);
    }
    if (expectRev != null && Number(expectRev) !== task.rev) {
      throw new WorkflowError(`${task.id} changed since you read it (rev ${task.rev}, you expected ${expectRev}). Read it again.`, EXIT.CONFLICT);
    }
    const out = await change(task);
    if (out === false) return { text: null, task };
    task.rev += 1;
    task.updated = isoStamp(when);
    return { text: serializeTask(task), task };
  }, { agent });
  if (board) await writeBoard(p);
  return result.task;
}

function addNote(task, text, agent, when) {
  const line = `- ${shortStamp(when)}${agent ? ` · ${agent}` : ""}: ${text}`;
  if (/^## Notes\s*$/m.test(task.body)) task.body = `${task.body}\n${line}`;
  else task.body = `${task.body ? `${task.body}\n\n` : ""}## Notes\n\n${line}`;
}

function blockers(p, task) {
  const all = new Map(listTasks(p).map((t) => [t.id, t]));
  return task.depends.filter((d) => !all.has(d) || all.get(d).status !== "done");
}

export async function claimTask(p, id, { agent, force = false, when = new Date() }) {
  checkAgent(agent);
  return updateTask(p, id, (task) => {
    if (task.owner && task.owner !== agent && !force) {
      throw new WorkflowError(`${task.id} is already claimed by ${task.owner}.`, EXIT.CONFLICT);
    }
    if (task.status === "done") throw new WorkflowError(`${task.id} is already done.`, EXIT.CONFLICT);
    const waiting = blockers(p, task);
    if (waiting.length && !force) {
      throw new WorkflowError(`${task.id} waits for ${waiting.join(", ")}. Finish those first, or use --force.`, EXIT.CONFLICT);
    }
    if (task.owner === agent && task.status === "doing") return false;
    task.owner = agent;
    task.status = "doing";
  }, { agent, when });
}

export async function moveTask(p, id, status, { agent, force = false, expectRev, when = new Date() }) {
  checkAgent(agent);
  const to = checkStatus(status);
  return updateTask(p, id, (task) => {
    if (task.owner && task.owner !== agent && !force) {
      throw new WorkflowError(`${task.id} belongs to ${task.owner}. Only the owner can move it (or use --force).`, EXIT.CONFLICT);
    }
    if (task.status === to) return false;
    // Starting work follows the same rule as claim: every task in depends must be done.
    if (to === "doing" && !force) {
      const waiting = blockers(p, task);
      if (waiting.length) throw new WorkflowError(`${task.id} waits for ${waiting.join(", ")}. Finish those first, or use --force.`, EXIT.CONFLICT);
    }
    if (to === "todo") task.owner = "";
    else if (!task.owner) task.owner = agent;
    task.status = to;
  }, { agent, expectRev, when });
}

export async function releaseTask(p, id, { agent, force = false, when = new Date() }) {
  checkAgent(agent);
  return updateTask(p, id, (task) => {
    if (task.owner && task.owner !== agent && !force) {
      throw new WorkflowError(`${task.id} belongs to ${task.owner}, not ${agent}.`, EXIT.CONFLICT);
    }
    if (!task.owner && task.status === "todo") return false;
    task.owner = "";
    if (task.status === "doing") task.status = "todo";
  }, { agent, when });
}

export async function noteTask(p, id, text, { agent, expectRev, when = new Date() }) {
  checkAgent(agent);
  const clean = oneLine(text, "Note");
  if (!clean) throw new WorkflowError("The note is empty.", EXIT.USAGE);
  refuseSecrets(clean, "note");
  return updateTask(p, id, (task) => addNote(task, clean, agent, when), { agent, expectRev, when });
}

/** Tasks an agent may start now: todo, not owned by someone else, every dependency done. */
export function readyTasks(p, agent = "") {
  const tasks = listTasks(p);
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  const rank = (t) => PRIORITIES.indexOf(t.priority) === -1 ? 1 : PRIORITIES.indexOf(t.priority);
  return tasks
    .filter((t) => t.status === "todo" && (!t.owner || t.owner === agent) && t.depends.every((d) => done.has(d)))
    .sort((a, b) => rank(a) - rank(b) || idNumber(a.id) - idNumber(b.id));
}

/** The next ready task. With claim, claim it; if another agent wins the race, try the next one. */
export async function nextTask(p, { agent, claim = false, when = new Date() }) {
  checkAgent(agent);
  // An agent that is already working on a task gets that task back, with or without --claim.
  const mine = listTasks(p).find((t) => t.owner === agent && t.status === "doing");
  if (mine) return { task: mine, already: true };
  for (const t of readyTasks(p, agent)) {
    if (!claim) return { task: t };
    try {
      return { task: await claimTask(p, t.id, { agent, when }), claimed: true };
    } catch (err) {
      if (err.exitCode !== EXIT.CONFLICT) throw err;
    }
  }
  return { task: null };
}

/** Problems in the task files: unknown status or priority, missing or circular dependencies. */
export function validateTasks(p) {
  const { tasks, broken } = loadTasks(p);
  const problems = broken.map((b) => b.message.startsWith(basename(b.file)) ? `${relPath(p.root, b.file)}${b.message.slice(basename(b.file).length)}` : `${relPath(p.root, b.file)}: ${b.message}`);
  const ids = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) {
    const where = relPath(p.root, t.file);
    if (!STATUSES.includes(t.status)) problems.push(`${where}: unknown status "${t.status}"`);
    if (!PRIORITIES.includes(t.priority)) problems.push(`${where}: unknown priority "${t.priority}"`);
    if (t.status === "doing" && !t.owner) problems.push(`${where}: status is doing but nobody owns it`);
    for (const d of t.depends) {
      if (!ID_RE.test(d)) problems.push(`${where}: "${d}" is not a task id`);
      else if (!ids.has(d)) problems.push(`${where}: depends on ${d}, which does not exist`);
    }
  }
  // Circular dependencies.
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      problems.push(`circular dependency: ${[...trail.slice(trail.indexOf(id)), id].join(" -> ")}`);
      return;
    }
    state.set(id, 1);
    for (const d of ids.get(id)?.depends || []) if (ids.has(d)) visit(d, [...trail, id]);
    state.set(id, 2);
  };
  for (const t of tasks) visit(t.id, []);
  return problems;
}

/** BOARD.md: a read-only overview generated from the task files. */
export function renderBoard(p, tasks = listTasks(p)) {
  const out = [
    "# Task board",
    "",
    "Generated from the files in `tasks/`. Do not edit this file: change the task files, then run `agent-workflow board`.",
    "",
  ];
  const groups = STATUSES.map((status) => [STATUS_TITLES[status], tasks.filter((t) => t.status === status)]);
  // Tasks with a status the tool does not know (a typo, or a hand edit) are shown, not hidden.
  const other = tasks.filter((t) => !STATUSES.includes(t.status));
  if (other.length) groups.push(["Other status", other]);
  for (const [title, group] of groups) {
    out.push(`## ${title} (${group.length})`, "");
    if (!group.length) out.push("- (none)");
    for (const t of group) {
      const bits = [];
      if (!STATUSES.includes(t.status)) bits.push(`status "${t.status}"`);
      if (t.owner) bits.push(`@${t.owner}`);
      if (t.priority !== "normal") bits.push(t.priority);
      if (t.depends.length) bits.push(`after ${t.depends.join(", ")}`);
      if (t.tags.length) bits.push(t.tags.map((x) => `#${x}`).join(" "));
      const link = relPath(p.work, t.file);
      out.push(`- [${t.id}](${link}) ${t.title}${bits.length ? ` · ${bits.join(" · ")}` : ""}`);
    }
    out.push("");
  }
  return out.join("\n");
}

export async function writeBoard(p) {
  return withLock(p.board, async () => {
    const text = renderBoard(p);
    if (readText(p.board) !== text) await atomicWrite(p.board, text);
    return text;
  });
}

export function taskSummary(t) {
  return {
    id: t.id, title: t.title, status: t.status, owner: t.owner, priority: t.priority,
    depends: t.depends, tags: t.tags, source: t.source, created: t.created, updated: t.updated, rev: t.rev,
  };
}
