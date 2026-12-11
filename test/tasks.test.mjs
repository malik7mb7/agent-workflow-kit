import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { project, WHEN } from "./helpers.mjs";
import { readText, EXIT } from "../src/fsx.mjs";
import {
  normalizeId, parseTask, serializeTask, addTask, getTask, listTasks, claimTask, moveTask, releaseTask, noteTask,
  nextTask, readyTasks, validateTasks, renderBoard, updateTask,
} from "../src/tasks.mjs";

const conflict = (re) => (err) => { assert.equal(err.exitCode, EXIT.CONFLICT); if (re) assert.match(err.message, re); return true; };

test("normalizeId accepts several spellings", () => {
  assert.equal(normalizeId("1"), "T-0001");
  assert.equal(normalizeId("t-12"), "T-0012");
  assert.equal(normalizeId("T-0003"), "T-0003");
  assert.equal(normalizeId("T12345"), "T-12345");
  assert.throws(() => normalizeId("abc"), /not a task id/);
});

test("parse and serialize keep unknown fields and free text", () => {
  const text = "# T-0007: Fix the cart\n\nstatus: Doing\nowner: codex-1\npriority: high\ndepends: T-0001, T-0002\ntags: cart\nsource: -\ncreated: x\nupdated: y\nrev: 4\nestimate: small\n\nSome free text.\n\n## Notes\n\n- a note\n";
  const t = parseTask(text, "f.md");
  assert.equal(t.id, "T-0007");
  assert.equal(t.title, "Fix the cart");
  assert.equal(t.status, "doing");
  assert.equal(t.owner, "codex-1");
  assert.deepEqual(t.depends, ["T-0001", "T-0002"]);
  assert.equal(t.rev, 4);
  assert.deepEqual(t.extra, { estimate: "small" });
  assert.match(t.body, /^Some free text\.\n\n## Notes/);
  const again = parseTask(serializeTask(t));
  assert.deepEqual({ ...again, file: "f.md" }, t);
});

test("a hand-written task with only a title works", () => {
  const t = parseTask("# T-0002 Just a title\n");
  assert.equal(t.status, "todo");
  assert.equal(t.owner, "");
  assert.equal(t.priority, "normal");
  assert.deepEqual(t.depends, []);
  assert.throws(() => parseTask("no heading"), /first line/);
});

test("addTask numbers tasks and writes the board", async (t) => {
  const p = await project(t);
  const a = await addTask(p, { title: "First", when: WHEN });
  const b = await addTask(p, { title: "Second: with / odd chars!", priority: "high", depends: ["1"], tags: ["Front End"], note: "start here", agent: "claude-1", when: WHEN });
  assert.equal(a.id, "T-0001");
  assert.equal(b.id, "T-0002");
  assert.deepEqual(readdirSync(p.tasks).sort(), ["T-0001-first.md", "T-0002-second-with-odd-chars.md"]);
  const saved = getTask(p, 2);
  assert.deepEqual(saved.depends, ["T-0001"]);
  assert.deepEqual(saved.tags, ["front-end"]);
  assert.match(saved.body, /2026-12-11 09:30 UTC · claude-1: start here/);
  assert.match(readText(p.board), /\[T-0002\]\(tasks\/T-0002-second-with-odd-chars\.md\) Second: with \/ odd chars! · high · after T-0001 · #front-end/);
});

test("addTask refuses bad input and secrets", async (t) => {
  const p = await project(t);
  await assert.rejects(addTask(p, { title: "" }), /needs a title/);
  await assert.rejects(addTask(p, { title: "two\nlines" }), /one line/);
  await assert.rejects(addTask(p, { title: "x", priority: "urgent" }), /Priority/);
  await assert.rejects(addTask(p, { title: "x", depends: ["T-0009"] }), /Unknown task/);
  await assert.rejects(addTask(p, { title: "x", note: "password=" + "abc123XYZ" }), (e) => e.exitCode === EXIT.SECRET);
  assert.equal(listTasks(p).length, 0);
});

test("claim: one owner, dependencies must be done", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await addTask(p, { title: "B", depends: ["T-0001"] });
  await assert.rejects(claimTask(p, "2", { agent: "a1" }), conflict(/waits for T-0001/));
  const a = await claimTask(p, "1", { agent: "a1" });
  assert.equal(a.status, "doing");
  assert.equal(a.owner, "a1");
  assert.equal(a.rev, 2);
  await assert.rejects(claimTask(p, "1", { agent: "a2" }), conflict(/already claimed by a1/));
  const same = await claimTask(p, "1", { agent: "a1" });
  assert.equal(same.rev, 2, "claiming your own task again changes nothing");
  const forced = await claimTask(p, "2", { agent: "a2", force: true });
  assert.equal(forced.owner, "a2");
  await assert.rejects(claimTask(p, "1", { agent: "" }), /Say which agent/);
  await assert.rejects(claimTask(p, "1", { agent: "bad name" }), /not valid/);
});

test("move: only the owner, unless forced; todo clears the owner", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await claimTask(p, "1", { agent: "a1" });
  await assert.rejects(moveTask(p, "1", "done", { agent: "a2" }), conflict(/belongs to a1/));
  await assert.rejects(moveTask(p, "1", "finished", { agent: "a1" }), /Status must be/);
  const r = await moveTask(p, "1", "review", { agent: "a1" });
  assert.equal(r.status, "review");
  const back = await moveTask(p, "1", "todo", { agent: "a2", force: true });
  assert.equal(back.owner, "");
  const blocked = await moveTask(p, "1", "blocked", { agent: "a3" });
  assert.equal(blocked.owner, "a3", "moving an unowned task makes you the owner");
  await assert.rejects(claimTask(p, "1", { agent: "a1" }), conflict());
  const done = await moveTask(p, "1", "done", { agent: "a3" });
  await assert.rejects(claimTask(p, "1", { agent: "a3" }), conflict(/already done/));
  assert.equal(done.status, "done");
});

test("expect-rev stops an edit based on an old read", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  const seen = getTask(p, 1);
  await noteTask(p, "1", "first", { agent: "a1", expectRev: seen.rev });
  await assert.rejects(noteTask(p, "1", "second", { agent: "a2", expectRev: seen.rev }), conflict(/changed since you read it/));
  await assert.rejects(moveTask(p, "1", "doing", { agent: "a2", expectRev: 1 }), conflict());
  const body = getTask(p, 1).body;
  assert.match(body, /first/);
  assert.doesNotMatch(body, /second/);
});

test("release gives the task back", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await claimTask(p, "1", { agent: "a1" });
  await assert.rejects(releaseTask(p, "1", { agent: "a2" }), conflict());
  const r = await releaseTask(p, "1", { agent: "a1" });
  assert.equal(r.owner, "");
  assert.equal(r.status, "todo");
});

test("notes are added under ## Notes and refuse secrets", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await noteTask(p, "1", "one", { agent: "a1", when: WHEN });
  await noteTask(p, "1", "two", { agent: "a2", when: WHEN });
  assert.equal(getTask(p, 1).body, "## Notes\n\n- 2026-12-11 09:30 UTC · a1: one\n- 2026-12-11 09:30 UTC · a2: two");
  await assert.rejects(noteTask(p, "1", "key " + "AKIA" + "ABCDABCDABCDABCD", { agent: "a1" }), (e) => e.exitCode === EXIT.SECRET);
  await assert.rejects(noteTask(p, "1", " ", { agent: "a1" }), /empty/);
  assert.doesNotMatch(readText(getTask(p, 1).file), /AKIA/);
});

test("next: priority first, then id; skips owned and waiting tasks", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "low", priority: "low" });
  await addTask(p, { title: "normal" });
  await addTask(p, { title: "high but waiting", priority: "high", depends: ["T-0002"] });
  await addTask(p, { title: "high", priority: "high" });
  assert.deepEqual(readyTasks(p).map((x) => x.title), ["high", "normal", "low"]);
  const first = await nextTask(p, { agent: "a1", claim: true });
  assert.equal(first.task.title, "high");
  assert.equal(first.claimed, true);
  const again = await nextTask(p, { agent: "a1" });
  assert.equal(again.already, true, "an agent that is already working gets its own task back");
  const other = await nextTask(p, { agent: "a2", claim: true });
  assert.equal(other.task.title, "normal");
  await moveTask(p, "2", "done", { agent: "a2" });
  assert.equal((await nextTask(p, { agent: "a3" })).task.title, "high but waiting");
});

test("next returns nothing when no task is ready", async (t) => {
  const p = await project(t);
  assert.equal((await nextTask(p, { agent: "a1", claim: true })).task, null);
});

test("validateTasks finds broken files, unknown values, missing and circular dependencies", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await addTask(p, { title: "B", depends: ["T-0001"] });
  await updateTask(p, "1", (x) => { x.depends = ["T-0002"]; });
  writeFileSync(join(p.tasks, "T-0003-x.md"), "# T-0003: X\n\nstatus: started\npriority: urgent\ndepends: T-0042\n");
  writeFileSync(join(p.tasks, "T-0004-y.md"), "oops\n");
  writeFileSync(join(p.tasks, "T-0005-z.md"), "# T-0005: Z\n\nstatus: doing\n");
  const problems = validateTasks(p).join("\n");
  assert.match(problems, /T-0004-y\.md: the first line/);
  assert.match(problems, /unknown status "started"/);
  assert.match(problems, /unknown priority "urgent"/);
  assert.match(problems, /depends on T-0042, which does not exist/);
  assert.match(problems, /circular dependency: T-0001 -> T-0002 -> T-0001/);
  assert.match(problems, /T-0005-z\.md: status is doing but nobody owns it/);
});

test("two files with the same id are reported, not guessed", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  writeFileSync(join(p.tasks, "T-0001-copy.md"), "# T-0001: Copy\n");
  assert.throws(() => getTask(p, 1), /Two files claim T-0001/);
  assert.throws(() => getTask(p, 9), /not found/);
});

test("the board lists every status", async (t) => {
  const p = await project(t);
  const empty = renderBoard(p);
  for (const h of ["## To do (0)", "## Doing (0)", "## Blocked (0)", "## Review (0)", "## Done (0)"]) assert.ok(empty.includes(h), h);
  assert.match(empty, /Do not edit this file/);
});
