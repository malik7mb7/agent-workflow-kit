// Command line for agent-workflow-kit.

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { WorkflowError, EXIT } from "./fsx.mjs";
import { findRoot, paths, hasWorkDir } from "./paths.mjs";
import { now, checkAgent, listOption } from "./util.mjs";
import * as tasks from "./tasks.mjs";
import { writeHandoff, readHandoff } from "./handoff.mjs";
import { addFact, removeFact, searchFacts, listFacts, MEMORY_LINE_LIMIT } from "./memory.mjs";
import { splitRequirements } from "./plan.mjs";
import { isSecretFileName } from "./secrets.mjs";
import { addSlot, slotsFor, exportSchedule, dayTitle } from "./schedule.mjs";
import { init, check, status, agentsBlock } from "./workflow.mjs";
import { readText } from "./fsx.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const FLAGS = new Set(["json", "claim", "force", "dry-run", "agents-md", "all", "help", "version"]);
const LISTS = new Set(["done", "next", "blocked", "files", "tasks", "depends", "tags"]);

export const HELP = `agent-workflow ${VERSION}: shared files for several AI coding agents.

Usage: agent-workflow <command> [options]

Setup
  init [--agents-md]                 Create agent-work/ (and a short section in AGENTS.md)
  status [--json]                    Tasks, latest handoff, memory and today's schedule
  check                              Find secrets, format mistakes and stale locks

Handoff between sessions
  handoff write --summary <text> [--done <text>]... [--next <text>]...
                [--blocked <text>]... [--files <path>]... [--tasks T-0001,...]
  handoff read [--count <n> | --all] [--from <agent>]

Task board
  task add <title> [--priority high|normal|low] [--depends T-0001,...] [--tags a,b] [--note <text>]
  task list [--status <s>] [--owner <agent>] [--json]
  task show <id> [--json]
  task next [--claim] [--json]       The next task you may start (and claim it)
  task claim <id> [--force]
  task move <id> <todo|doing|blocked|review|done> [--expect-rev <n>] [--force]
  task release <id> [--force]
  task note <id> <text> [--expect-rev <n>]
  board                              Rebuild BOARD.md and print it

Memory
  memory add <fact> [--topic <topic>]
  memory search <words>
  memory list
  memory remove --match <words>

Requirements to tasks
  plan split <file.md> [--dry-run] [--json]

Daily schedule
  schedule add --time HH:MM [--days daily|weekdays|mon,wed,fri] <what>
  schedule today [--date YYYY-MM-DD] [--for <agent>] [--json]
  schedule export [--format cron|schtasks] [--command <cmd>]   Print lines; installs nothing

Common options
  --agent <name>   Who you are (or set AGENT_NAME). Needed for every change.
  --dir <path>     Project folder (default: the nearest folder with agent-work/)

Exit codes: 0 ok, 1 failed, 2 usage, 3 secret refused, 4 conflict or lock.
`;

/** Parse argv into { _: positionals, ...options }. */
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { out._.push(...argv.slice(i + 1)); break; }
    if (a === "-h") { out.help = true; continue; }
    if (!a.startsWith("--") || a === "--") { out._.push(a); continue; }
    let key = a.slice(2);
    let value;
    const eq = key.indexOf("=");
    if (eq !== -1) { value = key.slice(eq + 1); key = key.slice(0, eq); }
    if (FLAGS.has(key)) {
      if (value !== undefined) throw new WorkflowError(`--${key} takes no value.`, EXIT.USAGE);
      out[key] = true;
      continue;
    }
    if (value === undefined) {
      if (i + 1 >= argv.length) throw new WorkflowError(`--${key} needs a value.`, EXIT.USAGE);
      value = argv[++i];
    }
    if (LISTS.has(key)) (out[key] ||= []).push(value);
    else out[key] = value;
  }
  return out;
}

const KNOWN = new Set([...FLAGS, ...LISTS, "agent", "dir", "summary", "count", "from", "priority", "note", "status", "owner",
  "expect-rev", "topic", "match", "time", "days", "date", "for", "format", "command"]);

function localDate(text, fallback) {
  if (!text) return fallback;
  const m = String(text).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new WorkflowError(`--date must be YYYY-MM-DD.`, EXIT.USAGE);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
}

function taskLine(t) {
  const bits = [t.status, t.priority !== "normal" ? t.priority : "", t.owner ? `@${t.owner}` : "", t.depends.length ? `after ${t.depends.join(", ")}` : ""].filter(Boolean);
  return `${t.id}  ${t.title}  (${bits.join(", ")})`;
}

export async function run(argv, { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const print = (s = "") => stdout.write(`${s}\n`);
  try {
    const args = parseArgs(argv);
    for (const k of Object.keys(args)) {
      if (k !== "_" && !KNOWN.has(k)) throw new WorkflowError(`Unknown option --${k}. See: agent-workflow --help`, EXIT.USAGE);
    }
    if (args.version) { print(VERSION); return EXIT.OK; }
    const [cmd, sub, ...rest] = args._;
    if (args.help || !cmd || cmd === "help") { print(HELP.trimEnd()); return cmd || args.help ? EXIT.OK : EXIT.USAGE; }

    const root = args.dir ? findRoot(args.dir) : findRoot(cwd);
    const p = paths(root);
    const when = now(env);
    const agent = args.agent || env.AGENT_NAME || "";
    const json = (v) => print(JSON.stringify(v, null, 2));
    const need = () => {
      if (!hasWorkDir(root)) throw new WorkflowError(`No agent-work/ folder in ${root} or above. Run: agent-workflow init`, EXIT.USAGE);
    };

    if (cmd === "init") {
      const r = await init(p, { agentsMd: Boolean(args["agents-md"]) });
      print(r.created.length ? `Created:\n${r.created.map((f) => `  ${f}`).join("\n")}` : "agent-work/ already exists. Nothing was overwritten.");
      if (r.agentsChange) print(`AGENTS.md: section ${r.agentsChange}.`);
      else print(`\nTell your agents about it. Add this to AGENTS.md (or run init --agents-md):\n\n${agentsBlock()}`);
      return EXIT.OK;
    }

    need();

    if (cmd === "status") {
      const s = status(p, { date: localDate(null, when) });
      if (args.json) { json(s); return EXIT.OK; }
      print(`Tasks: ${tasks.STATUSES.map((k) => `${s.tasks[k]} ${k}`).join(", ")}; ${s.ready} ready to start`);
      for (const d of s.doing) print(`  ${d.id} ${d.title} (@${d.owner})`);
      print(`Last handoff: ${s.handoff.latest || "none yet"}`);
      print(`Memory: ${s.memory.facts} fact${s.memory.facts === 1 ? "" : "s"}`);
      print(`Today: ${s.today.length ? s.today.map((t) => `${t.time} ${t.agent}`).join(", ") : "nothing scheduled"}`);
      return EXIT.OK;
    }

    if (cmd === "check") {
      const r = check(p);
      for (const w of r.warnings) print(`warning: ${w}`);
      for (const e of r.problems) print(`problem: ${e}`);
      print(r.problems.length ? `${r.problems.length} problem(s) found.` : "OK: no secrets, no format problems.");
      return r.problems.length ? EXIT.FAIL : EXIT.OK;
    }

    if (cmd === "board") {
      print((await tasks.writeBoard(p)).trimEnd());
      return EXIT.OK;
    }

    if (cmd === "handoff") {
      if (sub === "write") {
        const r = await writeHandoff(p, {
          agent, summary: args.summary, done: args.done, next: args.next, blocked: args.blocked, files: args.files,
          tasks: listOption(args.tasks),
        }, { when });
        print(`Handoff written to agent-work/HANDOFF.md${r.archived ? ` (${r.archived} old entr${r.archived === 1 ? "y" : "ies"} moved to archive/)` : ""}.`);
        return EXIT.OK;
      }
      if (sub === "read") {
        const count = args.all ? Infinity : Number.parseInt(args.count || "1", 10);
        if (!(count >= 1)) throw new WorkflowError("--count must be 1 or more.", EXIT.USAGE);
        const entries = readHandoff(p, { agent: args.from || "", count });
        print(entries.length ? entries.join("\n\n---\n\n") : "No handoff entries yet.");
        return EXIT.OK;
      }
      throw new WorkflowError("Use: handoff write | handoff read", EXIT.USAGE);
    }

    if (cmd === "task") {
      const id = rest[0];
      const needId = () => { if (!id) throw new WorkflowError(`Use: task ${sub} <id>`, EXIT.USAGE); return id; };
      switch (sub) {
        case "add": {
          const title = [id, ...rest.slice(1)].filter(Boolean).join(" ");
          const t = await tasks.addTask(p, {
            title, priority: args.priority, depends: listOption(args.depends), tags: listOption(args.tags),
            note: args.note || "", agent: checkAgent(agent), when,
          });
          if (args.json) json(tasks.taskSummary(t));
          else print(`Added ${t.id}: ${t.title} (${relative(root, t.file).split("\\").join("/")})`);
          return EXIT.OK;
        }
        case "list": {
          let list = tasks.listTasks(p);
          if (args.status) list = list.filter((t) => t.status === String(args.status).toLowerCase());
          if (args.owner) list = list.filter((t) => t.owner === args.owner);
          if (args.json) json(list.map(tasks.taskSummary));
          else print(list.length ? list.map(taskLine).join("\n") : "No tasks.");
          return EXIT.OK;
        }
        case "show": {
          const t = tasks.getTask(p, needId());
          if (args.json) json({ ...tasks.taskSummary(t), body: t.body });
          else print(readText(t.file).trimEnd());
          return EXIT.OK;
        }
        case "next": {
          const r = await tasks.nextTask(p, { agent: checkAgent(agent), claim: Boolean(args.claim), when });
          if (args.json) { json(r.task ? { ...tasks.taskSummary(r.task), claimed: Boolean(r.claimed), alreadyYours: Boolean(r.already) } : null); return r.task ? EXIT.OK : EXIT.FAIL; }
          if (!r.task) { print("No task is ready for you. Check BOARD.md for blocked work."); return EXIT.FAIL; }
          print(`${r.already ? "You are already working on" : r.claimed ? "Claimed" : "Next"}: ${taskLine(r.task)}`);
          print(`File: ${relative(root, r.task.file).split("\\").join("/")}`);
          return EXIT.OK;
        }
        case "claim": {
          const t = await tasks.claimTask(p, needId(), { agent, force: Boolean(args.force), when });
          print(`Claimed: ${taskLine(t)}`);
          return EXIT.OK;
        }
        case "move": {
          const to = rest[1];
          if (!to) throw new WorkflowError("Use: task move <id> <status>", EXIT.USAGE);
          const t = await tasks.moveTask(p, needId(), to, { agent, force: Boolean(args.force), expectRev: args["expect-rev"], when });
          print(`Moved: ${taskLine(t)}`);
          return EXIT.OK;
        }
        case "release": {
          const t = await tasks.releaseTask(p, needId(), { agent, force: Boolean(args.force), when });
          print(`Released: ${taskLine(t)}`);
          return EXIT.OK;
        }
        case "note": {
          const text = rest.slice(1).join(" ");
          const t = await tasks.noteTask(p, needId(), text, { agent, expectRev: args["expect-rev"], when });
          print(`Note added to ${t.id} (rev ${t.rev}).`);
          return EXIT.OK;
        }
        default:
          throw new WorkflowError("Use: task add | list | show | next | claim | move | release | note", EXIT.USAGE);
      }
    }

    if (cmd === "memory") {
      if (sub === "add") {
        const r = await addFact(p, { text: rest.join(" "), topic: args.topic, agent, when });
        if (r.duplicate) print("Already in memory. Nothing changed.");
        else print(`Saved under "${r.topic}".`);
        if (r.overLimit) print(`warning: MEMORY.md now has ${r.lineCount} lines (more than ${MEMORY_LINE_LIMIT}). Remove facts that are no longer true.`);
        return EXIT.OK;
      }
      if (sub === "search") {
        const hits = searchFacts(p, rest.join(" "));
        print(hits.length ? hits.map((h) => `${h.topic}: ${h.text}`).join("\n") : "No matching facts.");
        return hits.length ? EXIT.OK : EXIT.FAIL;
      }
      if (sub === "list") {
        const facts = listFacts(readText(p.memory));
        print(facts.length ? facts.map((h) => `${h.topic}: ${h.text}`).join("\n") : "Memory is empty.");
        return EXIT.OK;
      }
      if (sub === "remove") {
        const r = await removeFact(p, { match: args.match, agent });
        print(`Removed from "${r.removed.topic}": ${r.removed.text}`);
        return EXIT.OK;
      }
      throw new WorkflowError("Use: memory add | search | list | remove", EXIT.USAGE);
    }

    if (cmd === "plan") {
      if (sub !== "split" || !rest[0]) throw new WorkflowError("Use: plan split <requirements.md> [--dry-run]", EXIT.USAGE);
      // A secrets file is refused first, whoever asks.
      if (!args["dry-run"] && !isSecretFileName(rest[0])) checkAgent(agent);
      const rows = await splitRequirements(p, rest[0], { agent, dryRun: Boolean(args["dry-run"]), when, cwd });
      if (args.json) { json(rows); return EXIT.OK; }
      const fresh = rows.filter((r) => !r.existed).length;
      for (const r of rows) {
        const mark = r.existed ? "exists" : args["dry-run"] ? "would add" : "added";
        const extra = [r.tag ? `#${r.tag}` : "", r.priority !== "normal" ? r.priority : "", r.after.length ? `after ${r.after.join(", ")}` : "", r.notes.length ? `${r.notes.length} note(s)` : ""].filter(Boolean).join(", ");
        print(`${(r.id || "-").padEnd(6)} ${mark.padEnd(9)} ${r.title}${extra ? `  (${extra})` : ""}`);
      }
      print(`${rows.length} item(s): ${fresh} ${args["dry-run"] ? "would be added" : "added"}, ${rows.length - fresh} already on the board.`);
      return EXIT.OK;
    }

    if (cmd === "schedule") {
      if (sub === "add") {
        const r = await addSlot(p, { time: args.time, days: args.days, agent, what: rest.join(" ") });
        print(`Scheduled ${r.time} for ${r.agent}: ${r.what}`);
        return EXIT.OK;
      }
      if (sub === "today") {
        const date = localDate(args.date, when);
        const slots = slotsFor(p, date, { agent: args.for || "" });
        const ready = tasks.readyTasks(p);
        const doing = tasks.listTasks(p).filter((t) => t.status === "doing");
        if (args.json) { json({ date: dayTitle(date), slots: slots.map(({ time, agent: a, what }) => ({ time, agent: a, what })), ready: ready.map((t) => t.id), doing: doing.map((t) => ({ id: t.id, owner: t.owner })) }); return EXIT.OK; }
        print(`Schedule for ${dayTitle(date)}`);
        print(slots.length ? slots.map((s) => `  ${s.time}  ${s.agent.padEnd(12)} ${s.what}`).join("\n") : "  Nothing scheduled.");
        print(`Tasks: ${ready.length} ready${ready.length ? ` (${ready.slice(0, 5).map((t) => t.id).join(", ")}${ready.length > 5 ? ", ..." : ""})` : ""}, ${doing.length} in progress${doing.length ? ` (${doing.map((t) => `${t.id} @${t.owner}`).join(", ")})` : ""}`);
        return EXIT.OK;
      }
      if (sub === "export") {
        const lines = exportSchedule(p, { format: args.format || "cron", command: args.command || "YOUR-COMMAND" });
        print(lines.length ? lines.join("\n") : "SCHEDULE.md has no rows.");
        return EXIT.OK;
      }
      throw new WorkflowError("Use: schedule add | today | export", EXIT.USAGE);
    }

    throw new WorkflowError(`Unknown command "${cmd}". See: agent-workflow --help`, EXIT.USAGE);
  } catch (err) {
    if (err instanceof WorkflowError) {
      stderr.write(`${err.message}\n`);
      return err.exitCode;
    }
    stderr.write(`Error: ${err.message}\n`);
    return EXIT.FAIL;
  }
}
