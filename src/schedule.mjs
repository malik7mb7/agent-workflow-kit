// SCHEDULE.md: a table of recurring slots (time, days, agent, what).
// The CLI prints today's agenda and cron or Task Scheduler lines. It never installs anything.

import { readText, updateFile, WorkflowError, EXIT } from "./fsx.mjs";
import { oneLine, refuseSecrets, checkAgent, cell, unescapeCell } from "./util.mjs";

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_TITLES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HEADER = "| Time | Days | Agent | What |";

export function scheduleTemplate() {
  return [
    "# Daily schedule",
    "",
    "Recurring work for each agent. Time is the local time of the machine that runs the agent.",
    "Days: `daily`, `weekdays` (mon-fri), `weekends`, or a list such as `mon,wed,fri` or `sun-thu`.",
    "",
    HEADER,
    "|---|---|---|---|",
    "",
  ].join("\n");
}

/** Turn a days spec into a sorted list of day numbers (0 = Sunday). */
export function parseDays(spec) {
  const s = String(spec || "").trim().toLowerCase();
  if (s === "daily" || s === "every day") return [0, 1, 2, 3, 4, 5, 6];
  if (s === "weekdays") return [1, 2, 3, 4, 5];
  if (s === "weekends") return [0, 6];
  const out = new Set();
  for (const part of s.split(/\s*,\s*/)) {
    const range = part.match(/^([a-z]{3})(?:-([a-z]{3}))?$/);
    if (!range) throw new WorkflowError(`"${spec}" is not a days value. Use daily, weekdays, weekends, or mon,wed,fri or sun-thu.`, EXIT.USAGE);
    const a = DAY_NAMES.indexOf(range[1]);
    const b = range[2] ? DAY_NAMES.indexOf(range[2]) : a;
    if (a === -1 || b === -1) throw new WorkflowError(`Unknown day in "${spec}". Use ${DAY_NAMES.join(", ")}.`, EXIT.USAGE);
    for (let d = a; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === b) break;
    }
  }
  return [...out].sort((x, y) => x - y);
}

export function parseTime(text) {
  const m = String(text || "").trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new WorkflowError(`"${text}" is not a time. Use 24-hour HH:MM, for example 09:30.`, EXIT.USAGE);
  return { hour: Number(m[1]), minute: Number(m[2]), text: `${m[1].padStart(2, "0")}:${m[2]}` };
}

function splitRow(line) {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length) { cur += inner[i] + inner[i + 1]; i++; continue; }
    if (inner[i] === "|") { cells.push(cur); cur = ""; continue; }
    cur += inner[i];
  }
  cells.push(cur);
  return cells.map((c) => unescapeCell(c.trim()));
}

/** Read slots: [{ time, days, agent, what, line, error? }]. */
export function parseSchedule(text) {
  const rows = [];
  text.split("\n").forEach((line, i) => {
    if (!/^\s*\|/.test(line)) return;
    const cells = splitRow(line);
    if (/^time$/i.test(cells[0]) || cells.every((c) => /^:?-{3,}:?$/.test(c))) return;
    const row = { time: cells[0], days: cells[1] || "", agent: cells[2] || "", what: cells.slice(3).join(" | "), line: i + 1 };
    try {
      row.time = parseTime(row.time).text;
      row.dayList = parseDays(row.days);
      checkAgent(row.agent);
      if (!row.what) throw new WorkflowError("the What column is empty");
    } catch (err) {
      row.error = err.message;
    }
    rows.push(row);
  });
  return rows;
}

export async function addSlot(p, { time, days, agent, what }) {
  checkAgent(agent);
  const t = parseTime(time);
  const dayList = parseDays(days || "daily");
  const text = oneLine(what, "What");
  if (!text) throw new WorkflowError("Say what the agent should do.", EXIT.USAGE);
  refuseSecrets(text, "schedule");
  const row = `| ${t.text} | ${cell(String(days || "daily").trim().toLowerCase())} | ${agent} | ${cell(text)} |`;
  await updateFile(p.schedule, (before) => {
    const src = before || scheduleTemplate();
    const lines = src.replace(/\s+$/, "").split("\n");
    let start = lines.findIndex((l) => /^\|\s*time\s*\|/i.test(l));
    if (start === -1) {
      lines.push("", HEADER, "|---|---|---|---|");
      start = lines.length - 2;
    }
    let end = start + 2;
    while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
    const body = lines.slice(start + 2, end);
    const key = (l) => {
      const c = splitRow(l);
      return `${c[0].padStart(5, "0")} ${c[2] || ""}`;
    };
    body.push(row);
    body.sort((a, b) => key(a).localeCompare(key(b)));
    lines.splice(start + 2, end - (start + 2), ...body);
    return `${lines.join("\n")}\n`;
  }, { agent });
  return { time: t.text, days: dayList, agent, what: text };
}

/** Slots due on a date (by the date's local weekday), sorted by time. */
export function slotsFor(p, date, { agent = "" } = {}) {
  const rows = parseSchedule(readText(p.schedule)).filter((r) => !r.error);
  const dow = date.getDay();
  return rows.filter((r) => r.dayList.includes(dow) && (!agent || r.agent === agent)).sort((a, b) => a.time.localeCompare(b.time));
}

export function dayTitle(date) {
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return `${DAY_TITLES[date.getDay()]} ${iso}`;
}

/** Cron day-of-week field: 1-5, 0,6, *, or a list. */
function cronDays(list) {
  if (list.length === 7) return "*";
  const parts = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    parts.push(j - i >= 2 ? `${list[i]}-${list[j]}` : list.slice(i, j + 1).join(","));
    i = j;
  }
  return parts.join(",");
}

/** Text that is safe in a cmd.exe REM line: letters, digits, spaces and . , _ : / - only. */
export function safeNote(text) {
  return String(text).replace(/[^\p{L}\p{N} .,_:/-]+/gu, " ").replace(/\s+/g, " ").trim();
}

/**
 * Lines for crontab, or a cmd.exe script of schtasks commands for Windows.
 * They are printed for the user to read; nothing is installed or run.
 * The What text never reaches a command: in cron it is a comment line, and in the
 * Windows script it is reduced to safe characters on a REM line.
 */
export function exportSchedule(p, { format = "cron", command = "YOUR-COMMAND" } = {}) {
  if (!["cron", "schtasks"].includes(format)) throw new WorkflowError(`Unknown format "${format}". Use cron or schtasks.`, EXIT.USAGE);
  if (/[\r\n]/.test(command)) throw new WorkflowError("--command must be one line.", EXIT.USAGE);
  const rows = parseSchedule(readText(p.schedule)).filter((r) => !r.error);
  if (format === "schtasks") {
    if (/"/.test(command)) {
      throw new WorkflowError('--command cannot contain double quotes for schtasks. Put the command in a .cmd file and pass its path.', EXIT.USAGE);
    }
    // In a .cmd file "%" must be written as "%%".
    const tr = command.replace(/%/g, "%%");
    const out = [
      "@echo off",
      "REM Windows Task Scheduler commands made by agent-workflow from SCHEDULE.md.",
      "REM Read them, save them as a .cmd file, and run it in cmd.exe, not in PowerShell.",
    ];
    rows.forEach((r, n) => {
      const daily = r.dayList.length === 7;
      const days = r.dayList.map((d) => DAY_NAMES[d].toUpperCase()).join(",");
      // The row number keeps names unique when one agent has two slots at the same time.
      const name = `agent-workflow ${r.agent} ${r.time.replace(":", "")} ${n + 1}`;
      out.push(`REM ${safeNote(`${r.agent}: ${r.what}`)}`);
      out.push(`schtasks /Create /TN "${name}" /SC ${daily ? "DAILY" : `WEEKLY /D ${days}`} /ST ${r.time} /TR "${tr}"`);
    });
    return out;
  }
  // In a crontab command, "%" means a new line unless it is escaped.
  const cmd = command.replace(/%/g, "\\%");
  return rows.flatMap((r) => {
    const { hour, minute } = parseTime(r.time);
    return [`# ${`${r.agent}: ${r.what}`.replace(/[\r\n]/g, " ")}`, `${minute} ${hour} * * ${cronDays(r.dayList)} ${cmd}`];
  });
}
