import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { withLock, updateFile, atomicWrite, readText, lockIsStale, createExclusive, EXIT } from "../src/fsx.mjs";

function dir(t) {
  const d = mkdtempSync(join(tmpdir(), "awk-fsx-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

test("withLock runs callers one at a time", async (t) => {
  const file = join(dir(t), "f.md");
  let inside = 0;
  let max = 0;
  await Promise.all(Array.from({ length: 10 }, () => withLock(file, async () => {
    inside++;
    max = Math.max(max, inside);
    await new Promise((r) => setTimeout(r, 5));
    inside--;
  })));
  assert.equal(max, 1);
  assert.equal(existsSync(`${file}.lock`), false);
});

test("updateFile keeps every concurrent change (no lost updates)", async (t) => {
  const file = join(dir(t), "count.txt");
  await Promise.all(Array.from({ length: 25 }, () => updateFile(file, async (text) => {
    const n = Number(text || "0");
    await new Promise((r) => setTimeout(r, 1));
    return String(n + 1);
  })));
  assert.equal(readText(file), "25");
});

test("the lock is released when the callback throws", async (t) => {
  const file = join(dir(t), "f.md");
  await assert.rejects(withLock(file, async () => { throw new Error("boom"); }), /boom/);
  assert.equal(existsSync(`${file}.lock`), false);
  await withLock(file, async () => {});
});

test("a lock that is too old is broken", async (t) => {
  const file = join(dir(t), "f.md");
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: 1, host: "elsewhere", agent: "old", time: Date.now() - 60_000, token: "x" }));
  let ran = false;
  await withLock(file, async () => { ran = true; }, { staleMs: 30_000, timeoutMs: 2000 });
  assert.ok(ran);
});

test("a lock held by a dead process on this machine is broken", async (t) => {
  const file = join(dir(t), "f.md");
  // A pid that is very unlikely to exist.
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: 2 ** 22 - 7, host: hostname(), agent: "gone", time: Date.now(), token: "x" }));
  assert.equal(lockIsStale(`${file}.lock`, 30_000).stale, true);
  await withLock(file, async () => {}, { timeoutMs: 2000 });
});

test("a live lock makes others wait, then time out with a conflict", async (t) => {
  const file = join(dir(t), "f.md");
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid + 0, host: "other-host", agent: "busy-agent", time: Date.now(), token: "x" }));
  await assert.rejects(withLock(file, async () => {}, { timeoutMs: 150 }), (err) => {
    assert.equal(err.exitCode, EXIT.CONFLICT);
    assert.match(err.message, /locked by busy-agent/);
    return true;
  });
});

test("a lock file with unreadable content falls back to its age", (t) => {
  const d = dir(t);
  const lock = join(d, "f.md.lock");
  writeFileSync(lock, "");
  assert.equal(lockIsStale(lock, 30_000).stale, false);
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  assert.equal(lockIsStale(lock, 30_000).stale, true);
  assert.equal(lockIsStale(join(d, "missing.lock"), 30_000).gone, true);
});

test("atomicWrite leaves no temp files and replaces content", async (t) => {
  const d = dir(t);
  const file = join(d, "sub", "x.md");
  await atomicWrite(file, "one");
  await atomicWrite(file, "two");
  assert.equal(readText(file), "two");
  assert.deepEqual(readdirSync(join(d, "sub")), ["x.md"]);
});

test("readText removes BOM and CRLF, and returns empty for a missing file", (t) => {
  const d = dir(t);
  writeFileSync(join(d, "a.md"), "\uFEFFa\r\nb\r\n");
  assert.equal(readText(join(d, "a.md")), "a\nb\n");
  assert.equal(readText(join(d, "none.md")), "");
});

test("createExclusive never overwrites", (t) => {
  const file = join(dir(t), "x.md");
  assert.equal(createExclusive(file, "first"), true);
  assert.equal(createExclusive(file, "second"), false);
  assert.equal(readText(file), "first");
});
