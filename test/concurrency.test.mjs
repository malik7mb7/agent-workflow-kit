// Several real processes write to the same files at the same moment. Nothing may be lost.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { project, spawnCli } from "./helpers.mjs";
import { readText } from "../src/fsx.mjs";
import { listFacts } from "../src/memory.mjs";
import { listTasks, getTask, addTask, validateTasks, renderBoard } from "../src/tasks.mjs";
import { readHandoff } from "../src/handoff.mjs";

const AGENTS = 8;

test("parallel memory writes from separate processes are all kept", async (t) => {
  const p = await project(t);
  const runs = [];
  for (let a = 0; a < AGENTS; a++) {
    runs.push((async () => {
      for (let i = 0; i < 4; i++) {
        const r = await spawnCli(p.root, ["memory", "add", `fact ${a}-${i}`, "--topic", `T${i % 2}`, "--agent", `agent-${a}`]);
        assert.equal(r.code, 0, r.err);
      }
    })());
  }
  await Promise.all(runs);
  const facts = listFacts(readText(p.memory));
  assert.equal(facts.length, AGENTS * 4);
  assert.equal(new Set(facts.map((f) => f.text)).size, AGENTS * 4);
  assert.equal(readdirSync(p.work).filter((f) => f.endsWith(".lock") || f.endsWith(".tmp")).length, 0);
});

test("parallel task adds never reuse an id", async (t) => {
  const p = await project(t);
  const results = await Promise.all(Array.from({ length: AGENTS * 2 }, (_, i) => spawnCli(p.root, ["task", "add", `task ${i}`, "--agent", `agent-${i % AGENTS}`])));
  for (const r of results) assert.equal(r.code, 0, r.err);
  const tasks = listTasks(p);
  assert.equal(tasks.length, AGENTS * 2);
  assert.equal(new Set(tasks.map((x) => x.id)).size, AGENTS * 2);
  assert.deepEqual(validateTasks(p), []);
  assert.equal(readText(p.board), renderBoard(p), "the board matches the tasks after the last writer");
});

test("when many agents claim the same task, exactly one wins", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "the only task" });
  const results = await Promise.all(Array.from({ length: AGENTS }, (_, i) => spawnCli(p.root, ["task", "claim", "T-0001", "--agent", `agent-${i}`])));
  const winners = results.filter((r) => r.code === 0);
  const losers = results.filter((r) => r.code === 4);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, AGENTS - 1);
  for (const l of losers) assert.match(l.err, /already claimed by agent-\d/);
  const task = getTask(p, 1);
  assert.match(winners[0].out, new RegExp(`@${task.owner}`));
  assert.equal(task.rev, 2);
});

test("task next --claim hands different tasks to different agents", async (t) => {
  const p = await project(t);
  for (let i = 0; i < AGENTS; i++) await addTask(p, { title: `job ${i}` });
  const results = await Promise.all(Array.from({ length: AGENTS }, (_, i) => spawnCli(p.root, ["task", "next", "--claim", "--json", "--agent", `agent-${i}`])));
  const claimed = results.map((r) => JSON.parse(r.out));
  assert.ok(claimed.every((c) => c && c.claimed));
  assert.equal(new Set(claimed.map((c) => c.id)).size, AGENTS);
  assert.ok(listTasks(p).every((x) => x.status === "doing" && x.owner));
});

// 20 processes that start at the same instant (a barrier), with a lock left behind by a
// dead process in the way. This is the case that lost about half the writes before.
const BARRIER = 20;
const WORKER = fileURLToPath(new URL("./barrier-worker.mjs", import.meta.url));

function deadPid() {
  return spawnSync(process.execPath, ["-e", "0"]).pid;
}

function plantDeadLock(file) {
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: deadPid(), host: hostname(), agent: "ghost", time: Date.now(), token: "dead" }));
}

async function atOnce(root, argvFor) {
  const startAt = Date.now() + 1500;
  return Promise.all(Array.from({ length: BARRIER }, (_, i) => new Promise((resolve) => {
    const child = spawn(process.execPath, [WORKER, String(startAt), ...argvFor(i)], { cwd: root });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
  })));
}

test("barrier: 20 memory writes at the same instant, past a dead lock, are all kept", async (t) => {
  const p = await project(t);
  plantDeadLock(p.memory);
  const results = await atOnce(p.root, (i) => ["memory", "add", `barrier fact ${i}`, "--agent", `a${i}`]);
  for (const r of results) assert.equal(r.code, 0, r.err);
  const facts = listFacts(readText(p.memory)).filter((f) => f.text.startsWith("barrier fact"));
  assert.equal(facts.length, BARRIER);
  assert.deepEqual(readdirSync(p.work).filter((f) => /\.(lock|break|tmp)$/.test(f)), []);
});

test("barrier: 20 notes on one task at the same instant are all kept", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "shared" });
  plantDeadLock(getTask(p, 1).file);
  const results = await atOnce(p.root, (i) => ["task", "note", "1", `barrier note ${i}`, "--agent", `a${i}`]);
  for (const r of results) assert.equal(r.code, 0, r.err);
  const task = getTask(p, 1);
  assert.equal((task.body.match(/barrier note \d+/g) || []).length, BARRIER);
  assert.equal(task.rev, 1 + BARRIER);
});

test("barrier: 20 claims of one task at the same instant have exactly one winner", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "the only task" });
  plantDeadLock(getTask(p, 1).file);
  const results = await atOnce(p.root, (i) => ["task", "claim", "1", "--agent", `a${i}`]);
  const winners = results.filter((r) => r.code === 0);
  assert.equal(winners.length, 1, results.map((r) => r.err).join(""));
  assert.equal(results.filter((r) => r.code === 4).length, BARRIER - 1);
  const task = getTask(p, 1);
  assert.match(winners[0].out, new RegExp(`@${task.owner}\\)`));
  assert.equal(task.rev, 2);
});

test("barrier: two plan splits of the same file at the same instant add each item once", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "## Checkout\n\n- Cart page\n- Payment [after 1]\n- Receipt email\n");
  const startAt = Date.now() + 1500;
  const results = await Promise.all([0, 1, 2, 3].map((i) => new Promise((resolve) => {
    const child = spawn(process.execPath, [WORKER, String(startAt), "plan", "split", "req.md", "--agent", `p${i}`], { cwd: p.root });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, err }));
  })));
  for (const r of results) assert.equal(r.code, 0, r.err);
  const tasks = listTasks(p);
  assert.deepEqual(tasks.map((x) => x.title), ["Cart page", "Payment", "Receipt email"]);
  assert.deepEqual(tasks[1].depends, ["T-0001"]);
});

test("parallel notes on one task and parallel handoffs are all kept", async (t) => {
  const p = await project(t);
  await addTask(p, { title: "shared" });
  const notes = Array.from({ length: AGENTS }, (_, i) => spawnCli(p.root, ["task", "note", "1", `note from ${i}`, "--agent", `agent-${i}`]));
  const handoffs = Array.from({ length: AGENTS }, (_, i) => spawnCli(p.root, ["handoff", "write", "--summary", `session ${i}`, "--agent", `agent-${i}`]));
  for (const r of await Promise.all([...notes, ...handoffs])) assert.equal(r.code, 0, r.err);
  const task = getTask(p, 1);
  for (let i = 0; i < AGENTS; i++) assert.ok(task.body.includes(`note from ${i}`), `note ${i}`);
  assert.equal(task.rev, 1 + AGENTS);
  const entries = readHandoff(p, { count: Infinity });
  assert.equal(entries.length, AGENTS);
  for (let i = 0; i < AGENTS; i++) assert.ok(entries.some((e) => e.includes(`session ${i}`)), `session ${i}`);
});
