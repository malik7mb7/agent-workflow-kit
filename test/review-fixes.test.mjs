// Regression tests for the findings of the independent review.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, readdirSync, symlinkSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, hostname } from "node:os";
import { project, cli, WHEN } from "./helpers.mjs";
import { readText, withLock, breakStaleLock, lockIsStale, STALE_MS, WAIT_MS, EXIT } from "../src/fsx.mjs";
import { findSecrets } from "../src/secrets.mjs";
import { addTask, getTask, claimTask, nextTask, listTasks, validateTasks, renderBoard, noteTask } from "../src/tasks.mjs";
import { splitRequirements, parseRequirements } from "../src/plan.mjs";
import { writeHandoff, readHandoff, splitEntries } from "../src/handoff.mjs";
import { addFact, countLines, MEMORY_LINE_LIMIT } from "../src/memory.mjs";
import { check, init, AGENTS_START, AGENTS_END, agentsBlock } from "../src/workflow.mjs";
import { slugify } from "../src/util.mjs";

// ---- 1. Locks ----

test("a waiting writer waits longer than a lock can live", () => {
  assert.ok(WAIT_MS > STALE_MS);
});

test("the lock records the moment it was taken, not when waiting began", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awk-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "f.md");
  let releaseFirst;
  const first = withLock(file, () => new Promise((r) => { releaseFirst = r; }));
  await new Promise((r) => setTimeout(r, 20));
  const waitStarted = Date.now();
  const second = withLock(file, () => JSON.parse(readFileSync(`${file}.lock`, "utf8")).time);
  await new Promise((r) => setTimeout(r, 200));
  releaseFirst();
  await first;
  const taken = await second;
  assert.ok(taken >= waitStarted + 150, `lock time ${taken - waitStarted} ms after waiting began`);
});

test("breaking a stale lock never removes a lock that changed since it was judged", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awk-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, "f.md.lock");
  const dead = JSON.stringify({ pid: 2 ** 22 - 7, host: hostname(), time: Date.now(), token: "old" });
  writeFileSync(lock, dead);
  const judged = lockIsStale(lock);
  assert.equal(judged.stale, true);
  // Another process broke it and a live writer took the lock in the meantime.
  const live = JSON.stringify({ pid: process.pid, host: hostname(), time: Date.now(), token: "live" });
  writeFileSync(lock, live);
  assert.equal(breakStaleLock(lock, judged.raw, STALE_MS), false);
  assert.equal(readFileSync(lock, "utf8"), live);
  assert.deepEqual(readdirSync(dir), ["f.md.lock"], "the .break guard is removed");
  // Unchanged: it is removed.
  writeFileSync(lock, dead);
  assert.equal(breakStaleLock(lock, dead, STALE_MS), true);
  assert.deepEqual(readdirSync(dir), []);
});

test("only one process at a time may break a lock (the .break guard)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awk-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, "f.md.lock");
  writeFileSync(lock, "x");
  writeFileSync(`${lock}.break`, "123");
  assert.equal(breakStaleLock(lock, "x", STALE_MS), false);
  assert.equal(readFileSync(lock, "utf8"), "x");
});

// ---- 3. AGENTS.md markers ----

for (const [name, text] of [
  ["only a start marker", `# Rules\n\n${AGENTS_START}\nmy text that must stay\n`],
  ["only an end marker", `# Rules\n\nmy text that must stay\n${AGENTS_END}\n`],
  ["markers in the wrong order", `# Rules\n\n${AGENTS_END}\nmy text\n${AGENTS_START}\n`],
  ["two sections", `${AGENTS_START}\na\n${AGENTS_END}\nmine\n${AGENTS_START}\nb\n${AGENTS_END}\n`],
]) {
  test(`init --agents-md refuses AGENTS.md with ${name} and leaves it unchanged`, async (t) => {
    const p = await project(t, { setup: false });
    writeFileSync(p.agentsMd, text);
    const r = await cli(p.root, ["init", "--agents-md"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /AGENTS\.md was not changed/);
    assert.equal(readText(p.agentsMd), text);
  });
}

test("init --agents-md keeps the text around one valid pair", async (t) => {
  const p = await project(t, { setup: false });
  writeFileSync(p.agentsMd, `before\n${AGENTS_START}\nold\n${AGENTS_END}\nafter\n`);
  await init(p, { agentsMd: true });
  assert.equal(readText(p.agentsMd), `before\n${agentsBlock()}\nafter\n`);
});

// ---- 4, 5, 6. plan split ----

test("Arabic headings and titles keep Arabic tags and file names", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "## الدفع\n\n- صفحة السلة\n- الدفع بالبطاقة [after 1]\n\n## الحساب\n\n- تسجيل الدخول\n- سجل الطلبات [after 1]\n");
  await splitRequirements(p, "req.md", { agent: "a1" });
  const tasks = listTasks(p);
  assert.deepEqual(tasks.map((x) => x.tags[0]), ["الدفع", "الدفع", "الحساب", "الحساب"]);
  assert.ok(readdirSync(p.tasks).includes("T-0001-صفحة-السلة.md"));
  assert.deepEqual(tasks[1].depends, ["T-0001"]);
  assert.deepEqual(tasks[3].depends, ["T-0003"], "[after 1] points into its own heading");
  assert.equal(slugify("مُحَمَّد"), "محمد");
});

test("[after n] uses the heading position, not its name", () => {
  const items = parseRequirements("## Setup\n\n- a\n- b\n\n## Setup\n\n- c\n- d [after 1]\n");
  assert.equal(items[3].afterItems[0], items[2]);
  assert.notEqual(items[0].hash, items[2].hash);
});

test("[after T-n] for a missing task is refused before anything is written, also in a dry run", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "- first\n- second [after T-0099]\n");
  for (const dryRun of [true, false]) {
    await assert.rejects(splitRequirements(p, "req.md", { agent: "a1", dryRun }), /T-0099.*Nothing was written/);
  }
  assert.equal(listTasks(p).length, 0);
});

test("a split that stopped half-way is finished by running it again", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "- first [after 2]\n- second\n");
  await splitRequirements(p, "req.md", { agent: "a1" });
  assert.deepEqual(getTask(p, 1).depends, ["T-0002"], "a dependency on a later item");
  // Simulate a stop before the dependency pass.
  const file = getTask(p, 1).file;
  writeFileSync(file, readText(file).replace("depends: T-0002", "depends: -"));
  const again = await splitRequirements(p, "req.md", { agent: "a1" });
  assert.ok(again.every((r) => r.existed));
  assert.deepEqual(getTask(p, 1).depends, ["T-0002"]);
});

test("plan split refuses a link with an innocent name that points to a secrets file", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, ".env"), "X=1\n");
  try {
    symlinkSync(join(p.root, ".env"), join(p.root, "requirements.md"));
  } catch {
    t.skip("this system does not allow creating symbolic links");
    return;
  }
  await assert.rejects(splitRequirements(p, "requirements.md", { agent: "a1" }), (e) => e.exitCode === EXIT.SECRET && /a link to \.env/.test(e.message));
});

// ---- 7, 8, 10. Tasks ----

test("a task whose first line does not match its file name is reported and refused", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.tasks, "T-0002-copy.md"), "# T-0003: Copied file\n");
  assert.match(validateTasks(p).join("\n"), /agent-work\/tasks\/T-0002-copy\.md: the first line says T-0003, but the file name says T-0002/);
  assert.throws(() => getTask(p, 2), /Make them match/);
  await assert.rejects(claimTask(p, "2", { agent: "a1" }), /Make them match/);
  assert.equal(readText(join(p.tasks, "T-0002-copy.md")), "# T-0003: Copied file\n");
});

test("task next --claim gives back the task you already work on", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "A" });
  await addTask(p, { title: "B" });
  await claimTask(p, "1", { agent: "a1" });
  const r = await nextTask(p, { agent: "a1", claim: true });
  assert.equal(r.task.id, "T-0001");
  assert.equal(r.already, true);
  assert.equal(getTask(p, 2).owner, "", "no second task is claimed");
});

test("a hand-written body is kept byte for byte, including CRLF and a BOM", async (t) => {
  const p = await project(t);
  const body = "Context: see the issue tracker.\r\nowner: this line is prose, not a field\r\n\r\n  indented   text  \r\n\r\n\r\nend\r\n\r\n";
  const file = join(p.tasks, "T-0001-hand.md");
  writeFileSync(file, `\uFEFF# T-0001: Made by hand\r\n\r\n${body}`);
  const parsed = getTask(p, 1);
  assert.equal(parsed.owner, "", "a block without a known field is body text");
  await claimTask(p, "1", { agent: "a1" });
  const after = readFileSync(file, "utf8");
  assert.ok(after.startsWith("\uFEFF# T-0001: Made by hand\r\n\r\nstatus: doing\r\nowner: a1\r\n"));
  assert.ok(after.endsWith(`\r\n\r\n${body}`), JSON.stringify(after));
});

test("tasks with an unknown status still appear on the board", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.tasks, "T-0001-x.md"), "# T-0001: Typo task\n\nstatus: doign\n");
  const board = renderBoard(p);
  assert.match(board, /## Other status \(1\)\n\n- \[T-0001\]\(tasks\/T-0001-x\.md\) Typo task · status "doign"/);
});

test("adding a note keeps the rest of the body", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.tasks, "T-0001-x.md"), "# T-0001: X\n\nstatus: todo\n\nMy plan:\n\n1. one\n2. two\n");
  await noteTask(p, "1", "started", { agent: "a1", when: WHEN });
  assert.match(readText(getTask(p, 1).file), /My plan:\n\n1\. one\n2\. two\n\n## Notes\n\n- 2026-12-11 09:30 UTC · a1: started\n$/);
});

// ---- 11. Secrets ----

const CLEAN = [
  "The password: required.",
  "Token: refresh-flow is now used",
  "pwd: /var/www/app",
  "read password=os.environ['DB_PW'] at startup",
  "const accessToken: this.token",
  "secret: see 1Password vault",
  "كلمة المرور: قوية.",
  "api_key: config.apiKey is read in main.ts",
  "token: T-0004 is done",
  "password = getPassword() in auth.ts",
  "auth token: rotated-2026",
  "Set bearer: on for the gateway",
  "use `secret: ${{ secrets.DEPLOY }}` in the workflow",
  "password: hunter2 is the classic example",
  "تمت إضافة الرمز السري: مطلوب-دائماً",
  "Store the password in the vault; never paste it here.",
];
const FLAGGED = [
  "export PGPASSWORD=" + "S3cretPass!",
  "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=" + "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==;",
  "Authorization: Basic " + "YWRtaW46aHVudGVyMg==",
  "postgres://admin:" + "sunshine@db.internal/app",
  "password: " + "correcthorse",
  "hf_" + "abcdefghijklmnopqrstuvwxyzABCDEFGH",
  "https://hooks.slack.com/services/" + "T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX",
  "Authorization: Bearer " + "abcdef0123456789abcdef0123456789",
  "DB_PASS=" + "Winter2026x",
  "mysql -uroot -p" + "S3cretPass! app",
  "كلمة المرور هي " + "Winter2026x",
  "AKIA" + "iosfodnn7example",
  "sk_test_" + "4eC39HqLyjWDarjtT1zdp7dc",
  "pass: " + "Winter2026x",
  "password：" + "Winter2026x",
];

test("secret check: ordinary sentences are not refused", () => {
  for (const line of CLEAN) assert.deepEqual(findSecrets(line), [], line);
});

test("secret check: these secrets are found", () => {
  for (const line of FLAGGED) assert.ok(findSecrets(line).length, line);
});

// ---- Low items ----

test("the handoff archive stays newest first across several archiving rounds", async (t) => {
  const p = await project(t);
  for (let i = 1; i <= 7; i++) await writeHandoff(p, { agent: "a1", summary: `entry ${i}` }, { when: WHEN, keep: 2 });
  const order = (entries) => entries.map((e) => Number(e.match(/entry (\d)/)[1]));
  assert.deepEqual(order(readHandoff(p, { count: Infinity })), [7, 6]);
  assert.deepEqual(order(splitEntries(readText(p.handoffArchive)).entries), [5, 4, 3, 2, 1]);
});

test("a hand-made HANDOFF.md keeps its own headings in the intro", async (t) => {
  const p = await project(t);
  writeFileSync(p.handoff, "# Handoff\n\n## How we use this file\n\nWrite at the end.\n\n## 2026-12-10 · person\n\nOld entry.\n");
  for (let i = 0; i < 3; i++) await writeHandoff(p, { agent: "a1", summary: `new ${i}` }, { when: WHEN, keep: 2 });
  const text = readText(p.handoff);
  assert.match(text, /## How we use this file\n\nWrite at the end\./);
  assert.ok(text.indexOf("How we use") < text.indexOf("<!-- entries"));
  assert.doesNotMatch(readText(p.handoffArchive), /How we use/);
});

test("a memory file with CRLF line endings and a BOM keeps them", async (t) => {
  const p = await project(t);
  writeFileSync(p.memory, "\uFEFF# Memory\r\n\r\n## Build\r\n\r\n- old fact\r\n");
  await addFact(p, { text: "new fact", topic: "Build", agent: "a1", when: WHEN });
  assert.equal(readFileSync(p.memory, "utf8"), "\uFEFF# Memory\r\n\r\n## Build\r\n\r\n- old fact\r\n- new fact _(2026-12-11, a1)_\r\n");
});

test("line counting matches an editor and check warns only past 200 lines", async (t) => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\nb"), 2);
  const p = await project(t);
  const lines = (n) => `${Array.from({ length: n }, (_, i) => `- fact ${i}`).join("\n")}\n`;
  writeFileSync(p.memory, lines(MEMORY_LINE_LIMIT));
  assert.equal(check(p).warnings.filter((w) => /MEMORY/.test(w)).length, 0);
  writeFileSync(p.memory, lines(MEMORY_LINE_LIMIT + 1));
  assert.match(check(p).warnings.join("\n"), /MEMORY\.md has 201 lines/);
});

test("check reports temp files left by an interrupted write", async (t) => {
  const p = await project(t);
  const tmp = join(p.work, ".MEMORY.md.123.abcd.tmp");
  writeFileSync(tmp, "half");
  const { utimesSync } = await import("node:fs");
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(tmp, old, old);
  assert.match(check(p).warnings.join("\n"), /agent-work\/\.MEMORY\.md\.123\.abcd\.tmp was left by an interrupted write/);
});

test("paths in messages use forward slashes", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.tasks, "T-0001-x.md"), "nonsense\n");
  const problems = validateTasks(p);
  assert.ok(problems.length);
  for (const msg of problems) assert.doesNotMatch(msg, /\\/);
});
