// Turn a Markdown requirements file into tasks. Deterministic: no model, no network.
//
// Rules:
//  - Each top-level list item ("- ", "* ", "+ ", "1. ", "- [ ] ") becomes one task.
//  - Nested list items under it become its acceptance notes.
//  - The nearest heading above becomes a tag.
//  - Checked items ("- [x]") and code blocks are skipped.
//  - "[high]" or "[low]" in the item sets the priority.
//  - "[after 2]" (the item number within the same heading) or "[after T-0004]" adds a dependency.
//  - Re-running adds nothing twice: each task keeps a fingerprint of its item in "source:".
//  - The whole split runs under one lock, and every reference is checked before anything is
//    written. If a split stops half-way, running it again finishes it.

import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { WorkflowError, EXIT, withLock } from "./fsx.mjs";
import { isSecretFileName, findSecrets, describeSecrets } from "./secrets.mjs";
import { slugify, relPath } from "./util.mjs";
import { addTask, listTasks, normalizeId, updateTask, writeBoard } from "./tasks.mjs";

const MAX_BYTES = 1024 * 1024;
const MAX_TITLE = 100;

export function fingerprint(text) {
  const norm = text.toLocaleLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha1").update(norm).digest("hex").slice(0, 8);
}

const DONE = Symbol("checked item");

/** Parse requirement text into items: [{ title, notes, tag, priority, after, line, hash, index }]. */
export function parseRequirements(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const items = [];
  let tag = "";
  let heading = "";
  let headingNo = 0;
  let fence = null;
  let current = null;
  let indexInGroup = 0;
  const groupItems = new Map();
  lines.forEach((line, i) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      return;
    }
    if (f) {
      fence = f[1];
      current = null;
      return;
    }
    const h = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (h) {
      tag = slugify(h[1], 30);
      heading = h[1].trim();
      headingNo++;
      current = null;
      indexInGroup = 0;
      return;
    }
    const item = line.match(/^( {0,3})(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s+)?(.+)$/);
    if (item && item[1].length < 2) {
      indexInGroup++;
      if (item[2] && item[2].toLowerCase() === "x") {
        // A checked item makes no task, but "[after n]" may still name it: that is satisfied.
        groupItems.set(`${headingNo}#${indexInGroup}`, DONE);
        current = null;
        return;
      }
      let title = item[3].trim();
      let priority = "normal";
      const after = [];
      title = title.replace(/\[(high|low|normal)\]/gi, (_, p) => { priority = p.toLowerCase(); return ""; });
      title = title.replace(/\[after\s+([^\]]+)\]/gi, (_, list) => {
        after.push(...list.split(/[,\s]+/).filter(Boolean));
        return "";
      });
      title = title.replace(/\s{2,}/g, " ").trim();
      if (!title) { current = null; return; }
      current = { title, notes: [], tag, heading, group: headingNo, priority, after, line: i + 1, index: indexInGroup };
      items.push(current);
      groupItems.set(`${headingNo}#${indexInGroup}`, current);
      return;
    }
    const nested = line.match(/^\s{2,}(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/);
    if (nested && current) {
      current.notes.push(nested[1].trim());
      return;
    }
    if (line.trim() && current && /^\s{2,}\S/.test(line)) {
      // A wrapped line that continues the item.
      if (current.notes.length) current.notes[current.notes.length - 1] += ` ${line.trim()}`;
      else current.title += ` ${line.trim()}`;
      return;
    }
    if (!line.trim()) return;
    current = null;
  });
  // The fingerprint uses the heading text and the final title (after wrapped lines are joined).
  for (const it of items) it.hash = fingerprint(`${it.heading} ${it.title}`);
  // Resolve "[after 2]" to the item with that number under the same heading.
  for (const it of items) {
    it.afterItems = [];
    it.afterIds = [];
    for (const ref of it.after) {
      if (/^T-?\d+$/i.test(ref)) it.afterIds.push(normalizeId(ref));
      else if (/^\d+$/.test(ref) && groupItems.get(`${it.group}#${Number(ref)}`) === DONE) continue;
      else if (/^\d+$/.test(ref) && groupItems.has(`${it.group}#${Number(ref)}`) && groupItems.get(`${it.group}#${Number(ref)}`) !== it) it.afterItems.push(groupItems.get(`${it.group}#${Number(ref)}`));
      else throw new WorkflowError(`line ${it.line}: [after ${ref}] does not match an item under the same heading.`, EXIT.USAGE);
    }
  }
  return items;
}

function readRequirements(file) {
  const refuse = (name) => new WorkflowError(`Refused: ${name} looks like a secrets file. It was not opened.`, EXIT.SECRET);
  if (isSecretFileName(file)) throw refuse(basename(file));
  let real;
  try {
    real = realpathSync(file);
  } catch {
    throw new WorkflowError(`${basename(file)} does not exist.`, EXIT.USAGE);
  }
  // A link with an innocent name must not lead to a secrets file.
  if (isSecretFileName(real)) throw refuse(`${basename(file)} (a link to ${basename(real)})`);
  const st = statSync(real);
  if (!st.isFile()) throw new WorkflowError(`${file} is not a file.`, EXIT.USAGE);
  if (st.size > MAX_BYTES) throw new WorkflowError(`${file} is larger than 1 MB.`, EXIT.USAGE);
  return readFileSync(real, "utf8").replace(/^\uFEFF/, "");
}

/** Split a requirements file into tasks. With dryRun nothing is written. */
export async function splitRequirements(p, file, { agent = "", dryRun = false, when = new Date(), cwd } = {}) {
  // A relative path is read from the current folder first, then from the project root.
  const fromCwd = cwd ? resolve(cwd, file) : null;
  const abs = fromCwd && existsSync(fromCwd) ? fromCwd : resolve(p.root, file);
  const text = readRequirements(abs);
  const secrets = findSecrets(text);
  if (secrets.length) {
    throw new WorkflowError(`Refused: ${describeSecrets(secrets, basename(abs))}.\nNo tasks were made.`, EXIT.SECRET);
  }
  const items = parseRequirements(text);
  const shown = relPath(p.root, abs);
  const plan = async () => {
    const tasks = listTasks(p);
    const ids = new Set(tasks.map((t) => t.id));
    // Check every reference before anything is written.
    const unknown = [...new Set(items.flatMap((it) => it.afterIds).filter((id) => !ids.has(id)))];
    if (unknown.length) throw new WorkflowError(`[after ...] names a task that does not exist: ${unknown.join(", ")}. Nothing was written.`, EXIT.USAGE);
    const existing = new Map();
    for (const t of tasks) {
      const m = t.source.match(/#([0-9a-f]{8})$/);
      if (m) existing.set(m[1], t.id);
    }
    const rows = items.map((it) => {
      const long = it.title.length > MAX_TITLE;
      const title = long ? `${it.title.slice(0, MAX_TITLE - 1).trimEnd()}…` : it.title;
      const notes = [...(long ? [`Full text: ${it.title}`] : []), ...it.notes.map((n) => `Accept: ${n}`)];
      it.id = existing.get(it.hash) || null;
      return { title, tag: it.tag, priority: it.priority, line: it.line, notes, id: it.id, existed: Boolean(it.id), item: it };
    });
    if (!dryRun) {
      for (const row of rows) {
        if (row.existed) continue;
        const it = row.item;
        // Dependencies on items that already have an id are written with the task itself.
        const depends = [...it.afterIds, ...it.afterItems.map((x) => x.id).filter(Boolean)];
        const task = await addTask(p, {
          title: row.title, priority: it.priority, tags: it.tag ? [it.tag] : [], agent, when, board: false,
          depends: [...new Set(depends)],
          body: row.notes.length ? `## Acceptance\n\n${row.notes.map((n) => `- ${n.replace(/^Accept: /, "")}`).join("\n")}` : "",
          source: `${shown}:${it.line} #${it.hash}`,
        });
        row.id = it.id = task.id;
      }
      // Dependencies on later items, and any left out by an earlier split that stopped
      // half-way. Only missing ones are added, so this is safe to repeat.
      for (const row of rows) {
        const deps = [...row.item.afterIds, ...row.item.afterItems.map((x) => x.id)].filter(Boolean);
        if (!deps.length) continue;
        const current = listTasks(p).find((t) => t.id === row.id);
        if (current && deps.every((d) => current.depends.includes(d))) continue;
        await updateTask(p, row.id, (t) => {
          const add = deps.filter((d) => !t.depends.includes(d));
          if (!add.length) return false;
          t.depends.push(...add);
        }, { agent, when, board: false });
      }
      // The board is written once at the end, not after every task.
      await writeBoard(p);
    }
    return rows.map(({ item, ...rest }) => ({ ...rest, after: [...item.afterIds, ...item.afterItems.map((x) => x.id || `item ${x.index}`)] }));
  };
  // One split at a time, so two agents splitting the same file cannot both add the same items.
  return dryRun ? plan() : withLock(join(p.work, "plan"), plan, { agent });
}
