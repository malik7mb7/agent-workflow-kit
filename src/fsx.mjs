// Safe file access for several agents working at the same time.
// Every change is read-modify-write inside an exclusive lock, then an atomic replace.

import { openSync, writeSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync, existsSync, mkdirSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";

export class WorkflowError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.exitCode = code;
  }
}

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2, SECRET: 3, CONFLICT: 4 };

/** A lock older than this is treated as left behind. Locks normally last milliseconds. */
export const STALE_MS = 15000;
/** How long a writer waits for a lock. Longer than STALE_MS, so a left-behind lock is always cleared first. */
export const WAIT_MS = 30000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Windows briefly refuses access to a file that another process is opening, renaming or deleting. */
export function retryable(err) {
  return Boolean(err) && ["EPERM", "EBUSY", "EACCES"].includes(err.code);
}

function readRaw(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return "";
    throw err;
  }
}

/** Read a UTF-8 text file. Returns "" when it does not exist. Line endings become \n and a BOM is removed. */
export function readText(file) {
  return readRaw(file).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function unlinkQuiet(file) {
  try { unlinkSync(file); } catch {}
}

async function retry(fn, tries = 50) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (!retryable(err) || attempt >= tries) throw err;
      await sleep(10 + attempt * 5);
    }
  }
}

/** Write a file by writing a temp file next to it and renaming it over the target. */
export async function atomicWrite(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, text, "utf8");
    await retry(() => renameSync(tmp, file));
  } catch (err) {
    unlinkQuiet(tmp);
    throw err;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Decide whether an existing lock file was left behind by a dead or stuck holder.
 * Returns { stale, raw } where raw is the exact content that was judged.
 */
export function lockIsStale(lockFile, staleMs = STALE_MS, now = Date.now()) {
  let raw;
  let mtime;
  try {
    raw = readFileSync(lockFile, "utf8");
    mtime = statSync(lockFile).mtimeMs;
  } catch (err) {
    if (err.code === "ENOENT") return { stale: false, raw: null, gone: true };
    if (retryable(err)) return { stale: false, raw: null, busy: true };
    throw err;
  }
  let info = null;
  try { info = JSON.parse(raw); } catch {}
  const since = info && Number.isFinite(info.time) ? info.time : mtime;
  if (now - since > staleMs) return { stale: true, raw, why: "old" };
  if (info && info.host === hostname() && Number.isInteger(info.pid) && info.pid !== process.pid && !pidAlive(info.pid)) {
    return { stale: true, raw, why: "dead" };
  }
  return { stale: false, raw };
}

/**
 * Remove a left-behind lock. Only one process at a time may do this (it holds `<lock>.break`,
 * created exclusively), and it removes the lock only if the content is still exactly what was
 * judged stale. A lock that changed in the meantime belongs to a live writer and is left alone.
 */
export function breakStaleLock(lockFile, judgedRaw, staleMs) {
  const guard = `${lockFile}.break`;
  let fd;
  try {
    fd = openSync(guard, "wx");
  } catch (err) {
    if (err.code === "EEXIST") {
      // A breaker that died while holding the guard: clear it after a while.
      try {
        if (Date.now() - statSync(guard).mtimeMs > staleMs) unlinkSync(guard);
      } catch {}
      return false;
    }
    if (retryable(err)) return false;
    throw err;
  }
  try {
    writeSync(fd, String(process.pid));
    closeSync(fd);
    fd = undefined;
    let now;
    try { now = readFileSync(lockFile, "utf8"); } catch { return false; }
    if (now !== judgedRaw) return false;
    try { unlinkSync(lockFile); } catch { return false; }
    return true;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
    unlinkQuiet(guard);
  }
}

/**
 * Run fn while holding an exclusive lock on `file` (the lock is `file + ".lock"`).
 * Waits up to timeoutMs. Locks older than staleMs, or held by a dead process on this
 * machine, are removed (by one waiting process only).
 */
export async function withLock(file, fn, { timeoutMs = WAIT_MS, staleMs = STALE_MS, agent = "" } = {}) {
  const lockFile = `${file}.lock`;
  mkdirSync(dirname(lockFile), { recursive: true });
  const token = randomBytes(8).toString("hex");
  const started = Date.now();
  let wait = 5;
  for (;;) {
    try {
      const fd = openSync(lockFile, "wx");
      try {
        // The time is the moment the lock was taken, not the moment we started waiting.
        writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), agent, time: Date.now(), token }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if (err.code !== "EEXIST" && !retryable(err)) throw err;
    }
    const check = lockIsStale(lockFile, staleMs);
    if (check.gone) continue;
    if (check.stale && breakStaleLock(lockFile, check.raw, staleMs)) continue;
    if (Date.now() - started > timeoutMs) {
      let who = "";
      try { who = JSON.parse(readText(lockFile)).agent || ""; } catch {}
      throw new WorkflowError(`${basename(file)} is locked${who ? ` by ${who}` : ""}. Try again, or remove ${basename(lockFile)} if no agent is running.`, EXIT.CONFLICT);
    }
    await sleep(wait + Math.floor(Math.random() * wait));
    wait = Math.min(wait * 2, 100);
  }
  // Keep the lock's time fresh while fn runs, so a long hold (a large plan split) is not
  // taken for a left-behind lock. Only a lock that is still ours is rewritten.
  const heartbeat = setInterval(() => {
    try {
      const raw = readRaw(lockFile);
      if (!raw.includes(token)) return;
      const info = JSON.parse(raw);
      writeFileSync(lockFile, JSON.stringify({ ...info, time: Date.now() }));
    } catch {}
  }, Math.max(10, Math.floor(staleMs / 3)));
  heartbeat.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    // Remove the lock only if it is still ours.
    try {
      if (readRaw(lockFile).includes(token)) await retry(() => unlinkSync(lockFile), 20);
    } catch {}
  }
}

/**
 * Read, change and write one file under its lock. `change(text)` gets the text with \n line
 * endings and returns the new text (or { text, ... }), or null for no change.
 * A file that used CRLF line endings or a BOM keeps them.
 */
export async function updateFile(file, change, options = {}) {
  return withLock(file, async () => {
    const raw = readRaw(file);
    const bom = raw.startsWith("\uFEFF");
    const crlf = raw.includes("\r\n");
    const before = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const result = await change(before);
    const text = result && typeof result === "object" ? result.text : result;
    if (text != null && text !== before) {
      const out = (bom ? "\uFEFF" : "") + (crlf ? text.replace(/\r?\n/g, "\r\n") : text);
      await atomicWrite(file, out);
    }
    return result;
  }, options);
}

/** Create a file only if it does not exist yet. Returns true when created. */
export function createExclusive(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  try {
    const fd = openSync(file, "wx");
    try { writeSync(fd, text); } finally { closeSync(fd); }
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
}

export { existsSync };
