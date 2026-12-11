// Dependencies on task move, checked items named by [after n], relative requirement paths
// and long-held locks (release 0.1.0 checks).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { cli, project, WHEN } from "./helpers.mjs";
import { EXIT, lockIsStale, withLock } from "../src/fsx.mjs";
import { addTask, getTask, moveTask } from "../src/tasks.mjs";
import { parseRequirements, splitRequirements } from "../src/plan.mjs";

// ---------- AWK-01 ----------

test("task move to doing waits for dependencies, like claim", async (t) => {
  const p = await project(t);
  const first = await addTask(p, { title: "First", agent: "a1", when: WHEN });
  const second = await addTask(p, { title: "Second", depends: [first.id], agent: "a1", when: WHEN });
  await assert.rejects(moveTask(p, second.id, "doing", { agent: "b2", when: WHEN }), (err) => {
    assert.equal(err.exitCode, EXIT.CONFLICT);
    assert.match(err.message, /waits for T-0001/);
    return true;
  });
  assert.equal(getTask(p, second.id).status, "todo");
  const r = await cli(p.root, ["task", "move", "2", "doing", "--agent", "b2"]);
  assert.equal(r.code, EXIT.CONFLICT);
  // --force still works, and other moves are not affected.
  assert.equal((await moveTask(p, second.id, "doing", { agent: "b2", force: true, when: WHEN })).status, "doing");
  assert.equal((await moveTask(p, first.id, "doing", { agent: "a1", when: WHEN })).status, "doing");
});

// ---------- AWK-02 ----------

test("[after n] that points at a checked item counts as done", async (t) => {
  const items = parseRequirements("## Checkout\n\n- [x] Cart page\n- Payment with a card [after 1]\n");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Payment with a card");
  assert.deepEqual(items[0].afterItems, []);
  // Still an error for a number that matches nothing.
  assert.throws(() => parseRequirements("## A\n\n- [x] one\n- two [after 3]\n"), /does not match/);
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "## Checkout\n\n- [x] Cart page\n- Payment with a card [after 1]\n");
  const rows = await splitRequirements(p, "req.md", { agent: "a1", when: WHEN });
  assert.equal(rows.length, 1);
  assert.deepEqual(getTask(p, rows[0].id).depends, []);
});

// ---------- AWK-03 ----------

test("plan split reads a relative path from the current folder first", async (t) => {
  const p = await project(t);
  mkdirSync(join(p.root, "docs"));
  writeFileSync(join(p.root, "docs", "r2.md"), "- From docs\n");
  writeFileSync(join(p.root, "top.md"), "- From the root\n");
  const fromDocs = await cli(join(p.root, "docs"), ["plan", "split", "r2.md", "--dry-run"]);
  assert.equal(fromDocs.code, EXIT.OK, fromDocs.err);
  assert.match(fromDocs.out, /From docs/);
  // A path relative to the project root still works from a subfolder.
  const fromRoot = await cli(join(p.root, "docs"), ["plan", "split", "top.md", "--dry-run"]);
  assert.equal(fromRoot.code, EXIT.OK, fromRoot.err);
  assert.match(fromRoot.out, /From the root/);
});

// ---------- AWK-05 ----------

test("a lock held for longer than the stale time is kept fresh", async (t) => {
  const p = await project(t);
  const file = join(p.work, "long");
  await withLock(file, async () => {
    await sleep(400);
    assert.equal(lockIsStale(`${file}.lock`, 150).stale, false);
  }, { staleMs: 150 });
});
