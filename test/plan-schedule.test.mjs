import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { project, WHEN } from "./helpers.mjs";
import { readText, EXIT, WorkflowError } from "../src/fsx.mjs";
import { parseRequirements, splitRequirements, fingerprint } from "../src/plan.mjs";
import { listTasks, getTask } from "../src/tasks.mjs";
import { parseDays, parseTime, addSlot, slotsFor, parseSchedule, exportSchedule, dayTitle } from "../src/schedule.mjs";

const REQ = `# Online shop

Some intro text that is not a task.

## Checkout

- [ ] Cart page shows every item [high]
  - totals include tax
  - empty cart shows a message
- Pay by card [after 1]
- [x] Already finished item
* Email a receipt
  after payment succeeds

\`\`\`
- not a task, inside code
\`\`\`

## Admin

1. Orders list [low]
2) Export orders as CSV [after 1]
`;

test("parseRequirements follows the documented rules", () => {
  const items = parseRequirements(REQ);
  assert.deepEqual(items.map((i) => [i.title, i.tag, i.priority, i.line]), [
    ["Cart page shows every item", "checkout", "high", 7],
    ["Pay by card", "checkout", "normal", 10],
    ["Email a receipt after payment succeeds", "checkout", "normal", 12],
    ["Orders list", "admin", "low", 21],
    ["Export orders as CSV", "admin", "normal", 22],
  ]);
  assert.deepEqual(items[0].notes, ["totals include tax", "empty cart shows a message"]);
  assert.equal(items[1].afterItems[0], items[0]);
  assert.equal(items[4].afterItems[0], items[3]);
  assert.equal(items[0].hash, fingerprint("checkout Cart page shows every item"));
});

test("[after n] must point to an item under the same heading", () => {
  assert.throws(() => parseRequirements("## A\n\n- one [after 5]\n"), /does not match/);
  const ids = parseRequirements("- one [after T-3]\n");
  assert.deepEqual(ids[0].afterIds, ["T-0003"]);
});

test("plan split adds tasks once, with tags, priority, notes and dependencies", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "requirements.md"), REQ);
  const dry = await splitRequirements(p, "requirements.md", { dryRun: true });
  assert.equal(dry.length, 5);
  assert.equal(listTasks(p).length, 0, "dry run writes nothing");

  const rows = await splitRequirements(p, "requirements.md", { agent: "planner", when: WHEN });
  assert.deepEqual(rows.map((r) => r.id), ["T-0001", "T-0002", "T-0003", "T-0004", "T-0005"]);
  const cart = getTask(p, 1);
  assert.equal(cart.priority, "high");
  assert.deepEqual(cart.tags, ["checkout"]);
  assert.match(cart.source, /^requirements\.md:7 #[0-9a-f]{8}$/);
  assert.match(cart.body, /## Acceptance\n\n- totals include tax\n- empty cart shows a message/);
  assert.deepEqual(getTask(p, 2).depends, ["T-0001"]);
  assert.deepEqual(getTask(p, 5).depends, ["T-0004"]);

  const again = await splitRequirements(p, "requirements.md", { agent: "planner" });
  assert.ok(again.every((r) => r.existed));
  assert.equal(listTasks(p).length, 5, "re-running adds nothing twice");

  writeFileSync(join(p.root, "requirements.md"), `${REQ}3. Refund an order\n`);
  const more = await splitRequirements(p, "requirements.md", { agent: "planner" });
  assert.equal(more.filter((r) => !r.existed).length, 1);
  assert.equal(listTasks(p).length, 6);
});

test("long items are shortened, with the full text kept", async (t) => {
  const p = await project(t);
  const long = `The system shall ${"do a very specific thing ".repeat(8)}`.trim();
  writeFileSync(join(p.root, "r.md"), `- ${long}\n`);
  const [row] = await splitRequirements(p, "r.md", {});
  assert.ok(row.title.length <= 100);
  assert.ok(row.title.endsWith("…"));
  assert.ok(getTask(p, 1).body.includes(long));
});

test("plan split never opens secret files and refuses files with secrets", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, ".env"), "SHOULD_NOT_BE_READ=1\n");
  await assert.rejects(splitRequirements(p, ".env", {}), (e) => e.exitCode === EXIT.SECRET && /looks like a secrets file/.test(e.message));
  await assert.rejects(splitRequirements(p, "deploy.pem", {}), (e) => e.exitCode === EXIT.SECRET);
  writeFileSync(join(p.root, "req.md"), "- Connect to the database at postgres://app:" + "Hunter22x@db/app\n");
  await assert.rejects(splitRequirements(p, "req.md", {}), (e) => e.exitCode === EXIT.SECRET && !e.message.includes("Hunter22x"));
  assert.equal(listTasks(p).length, 0);
});

test("parseDays and parseTime", () => {
  assert.deepEqual(parseDays("daily"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parseDays("weekdays"), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays("weekends"), [0, 6]);
  assert.deepEqual(parseDays("sun-thu"), [0, 1, 2, 3, 4]);
  assert.deepEqual(parseDays("fri-sun"), [0, 5, 6]);
  assert.deepEqual(parseDays("Mon, wed,fri"), [1, 3, 5]);
  assert.throws(() => parseDays("someday"), /not a days value/);
  assert.throws(() => parseDays("mon,xyz"), /Unknown day/);
  assert.equal(parseTime("9:05").text, "09:05");
  assert.throws(() => parseTime("24:00"), /24-hour/);
  assert.throws(() => parseTime("9am"), /24-hour/);
});

test("schedule rows are added sorted, pipes are escaped, today filters by weekday", async (t) => {
  const p = await project(t);
  await addSlot(p, { time: "14:00", days: "daily", agent: "codex-1", what: "Review work | merge" });
  await addSlot(p, { time: "09:00", days: "sun-thu", agent: "claude-1", what: "Take the next task" });
  await addSlot(p, { time: "09:00", days: "fri", agent: "aider", what: "Weekly clean-up" });
  const rows = parseSchedule(readText(p.schedule));
  assert.deepEqual(rows.map((r) => `${r.time} ${r.agent}`), ["09:00 aider", "09:00 claude-1", "14:00 codex-1"]);
  assert.equal(rows[2].what, "Review work | merge");
  assert.match(readText(p.schedule), /Review work \\\| merge/);
  const friday = new Date(2026, 11, 11, 12);
  assert.equal(dayTitle(friday), "Friday 2026-12-11");
  assert.deepEqual(slotsFor(p, friday).map((s) => s.agent), ["aider", "codex-1"]);
  assert.deepEqual(slotsFor(p, new Date(2026, 11, 13, 12)).map((s) => s.agent), ["claude-1", "codex-1"]);
  assert.deepEqual(slotsFor(p, friday, { agent: "codex-1" }).map((s) => s.time), ["14:00"]);
});

test("schedule refuses secrets and bad rows", async (t) => {
  const p = await project(t);
  await assert.rejects(addSlot(p, { time: "09:00", agent: "a1", what: "login with password=" + "Abc12345" }), (e) => e.exitCode === EXIT.SECRET);
  await assert.rejects(addSlot(p, { time: "09:00", agent: "a1", what: "" }), /Say what/);
  await assert.rejects(addSlot(p, { time: "9", agent: "a1", what: "x" }), /not a time/);
  writeFileSync(p.schedule, `${readText(p.schedule)}| 25:00 | daily | a1 | broken |\n| 10:00 | someday | a1 | broken |\n`);
  const bad = parseSchedule(readText(p.schedule)).filter((r) => r.error);
  assert.equal(bad.length, 2);
});

test("export prints cron lines with the note on its own line and % escaped", async (t) => {
  const p = await project(t);
  await addSlot(p, { time: "09:30", days: "weekdays", agent: "claude-1", what: "Take 100% of the next task #1" });
  await addSlot(p, { time: "18:00", days: "mon,wed,thu,sat", agent: "codex-1", what: "Review" });
  await addSlot(p, { time: "07:00", days: "daily", agent: "aider", what: "Morning check" });
  assert.deepEqual(exportSchedule(p), [
    "# aider: Morning check", "0 7 * * * YOUR-COMMAND",
    "# claude-1: Take 100% of the next task #1", "30 9 * * 1-5 YOUR-COMMAND",
    "# codex-1: Review", "0 18 * * 1,3,4,6 YOUR-COMMAND",
  ]);
  const cron = exportSchedule(p, { command: "date +%F >> log" });
  assert.equal(cron[1], "0 7 * * * date +\\%F >> log");
  assert.throws(() => exportSchedule(p, { format: "launchd" }), WorkflowError);
  assert.throws(() => exportSchedule(p, { command: "a\nb" }), /one line/);
});

test("the Windows export is a cmd.exe script where the What text cannot run", async (t) => {
  const p = await project(t);
  await addSlot(p, { time: "09:30", days: "weekdays", agent: "claude-1", what: "Next task; Remove-Item -Recurse C:\\ & del x | $(calc) `n" });
  await addSlot(p, { time: "09:30", days: "weekdays", agent: "claude-1", what: "Second slot at the same time" });
  await addSlot(p, { time: "07:00", days: "daily", agent: "aider", what: "Morning check" });
  const win = exportSchedule(p, { format: "schtasks", command: "C:\\agents\\run next 100%" });
  assert.equal(win[0], "@echo off");
  assert.match(win[2], /cmd\.exe, not in PowerShell/);
  assert.equal(win[3], "REM aider: Morning check");
  assert.equal(win[4], 'schtasks /Create /TN "agent-workflow aider 0700 1" /SC DAILY /ST 07:00 /TR "C:\\agents\\run next 100%%"');
  assert.equal(win[5], "REM claude-1: Next task Remove-Item -Recurse C: del x calc n");
  assert.match(win[6], /\/TN "agent-workflow claude-1 0930 2" \/SC WEEKLY \/D MON,TUE,WED,THU,FRI \/ST 09:30/);
  assert.match(win[8], /\/TN "agent-workflow claude-1 0930 3"/);
  for (const line of win.filter((l) => l.startsWith("REM"))) assert.doesNotMatch(line, /[;&|$`<>^%"()]/);
  assert.throws(() => exportSchedule(p, { format: "schtasks", command: 'run "x"' }), /double quotes/);
});
