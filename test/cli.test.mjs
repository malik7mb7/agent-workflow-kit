import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { project, cli, spawnCli } from "./helpers.mjs";
import { readText } from "../src/fsx.mjs";
import { parseArgs } from "../src/cli.mjs";
import { AGENTS_START, AGENTS_END } from "../src/workflow.mjs";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

test("parseArgs: values, flags, repeated lists and --", () => {
  const a = parseArgs(["task", "add", "x", "--done=a", "--done", "b", "--json", "--agent", "c1", "--", "--literal"]);
  assert.deepEqual(a, { _: ["task", "add", "x", "--literal"], done: ["a", "b"], json: true, agent: "c1" });
  assert.throws(() => parseArgs(["--agent"]), /needs a value/);
  assert.throws(() => parseArgs(["--json=yes"]), /takes no value/);
});

test("help, version and unknown input", async (t) => {
  const p = await project(t, { setup: false });
  const help = await cli(p.root, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: agent-workflow <command>/);
  assert.equal((await cli(p.root, [])).code, 2);
  assert.match((await cli(p.root, ["--version"])).out, /^\d+\.\d+\.\d+\n$/);
  const bad = await cli(p.root, ["status", "--colour", "red"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /Unknown option --colour/);
  assert.equal((await cli(p.root, ["dance"])).code, 2);
});

test("commands other than init need agent-work/", async (t) => {
  const p = await project(t, { setup: false });
  const r = await cli(p.root, ["status"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Run: agent-workflow init/);
});

test("init is safe to run twice and adds one AGENTS.md section", async (t) => {
  const p = await project(t, { setup: false });
  writeFileSync(p.agentsMd, "# AGENTS.md\n\nUse tabs.\n");
  const first = await cli(p.root, ["init", "--agents-md"]);
  assert.equal(first.code, 0);
  assert.match(first.out, /agent-work\/HANDOFF\.md/);
  assert.match(first.out, /AGENTS\.md: section added/);
  writeFileSync(p.memory, `${readText(p.memory)}\n## Keep\n\n- my fact\n`);
  const second = await cli(p.root, ["init", "--agents-md"]);
  assert.match(second.out, /Nothing was overwritten/);
  assert.match(second.out, /section unchanged/);
  assert.match(readText(p.memory), /my fact/);
  const agents = readText(p.agentsMd);
  assert.ok(agents.startsWith("# AGENTS.md\n\nUse tabs.\n"));
  assert.equal(agents.split(AGENTS_START).length, 2);
  assert.equal(agents.split(AGENTS_END).length, 2);
  // An old section is replaced, not duplicated.
  writeFileSync(p.agentsMd, agents.replace("Shared work between agents", "Old title"));
  assert.match((await cli(p.root, ["init", "--agents-md"])).out, /section updated/);
  assert.equal(readText(p.agentsMd), agents);
});

test("init without --agents-md prints the section to paste", async (t) => {
  const p = await project(t, { setup: false });
  const r = await cli(p.root, ["init"]);
  assert.match(r.out, /<!-- agent-workflow-kit:start -->/);
  assert.equal(readText(p.agentsMd), "");
});

test("the tool finds agent-work/ from a subfolder", async (t) => {
  const p = await project(t);
  const sub = join(p.root, "src", "deep");
  mkdirSync(sub, { recursive: true });
  const r = await cli(sub, ["task", "add", "from below", "--agent", "a1"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /agent-work\/tasks\/T-0001-from-below\.md/);
});

test("a full session through the CLI", async (t) => {
  const p = await project(t);
  const env = { AGENT_NAME: "claude-1" };
  assert.equal((await cli(p.root, ["task", "add", "Build", "the", "API", "--priority", "high"], env)).code, 0);
  assert.equal((await cli(p.root, ["task", "add", "Write docs", "--depends", "1", "--tags", "docs"], env)).code, 0);
  const next = await cli(p.root, ["task", "next", "--claim"], env);
  assert.match(next.out, /Claimed: T-0001  Build the API  \(doing, high, @claude-1\)/);
  const list = await cli(p.root, ["task", "list", "--json"], env);
  assert.deepEqual(JSON.parse(list.out).map((x) => [x.id, x.status]), [["T-0001", "doing"], ["T-0002", "todo"]]);
  assert.equal((await cli(p.root, ["task", "note", "1", "Using", "REST"], env)).code, 0);
  const shown = await cli(p.root, ["task", "show", "1"], env);
  assert.match(shown.out, /claude-1: Using REST/);
  assert.equal((await cli(p.root, ["task", "move", "1", "done"], env)).code, 0);
  assert.match((await cli(p.root, ["memory", "add", "API", "lives", "in", "api/", "--topic", "Layout"], env)).out, /Saved under "Layout"/);
  assert.match((await cli(p.root, ["memory", "search", "api"], env)).out, /Layout: API lives in api\//);
  assert.equal((await cli(p.root, ["memory", "search", "nothing"], env)).code, 1);
  assert.equal((await cli(p.root, ["handoff", "write", "--summary", "API done", "--next", "Write docs", "--tasks", "1"], env)).code, 0);
  assert.match((await cli(p.root, ["handoff", "read"], env)).out, /API done/);
  assert.equal((await cli(p.root, ["schedule", "add", "--time", "09:00", "--days", "weekdays", "Take", "the", "next", "task"], env)).code, 0);
  const today = await cli(p.root, ["schedule", "today", "--date", "2026-12-11"], env);
  assert.match(today.out, /Schedule for Friday 2026-12-11\n {2}09:00 {2}claude-1 {5}Take the next task\nTasks: 1 ready \(T-0002\), 0 in progress/);
  const weekend = await cli(p.root, ["schedule", "today", "--date", "2026-12-12"], env);
  assert.match(weekend.out, /Nothing scheduled/);
  const status = await cli(p.root, ["status", "--json"], env);
  const s = JSON.parse(status.out);
  assert.equal(s.tasks.done, 1);
  assert.equal(s.ready, 1);
  assert.equal(s.memory.facts, 1);
  assert.match(s.handoff.latest, /claude-1/);
  const check = await cli(p.root, ["check"], env);
  assert.equal(check.code, 0, check.out);
});

test("exit codes: 3 for a secret, 4 for a conflict, 2 for usage", async (t) => {
  const p = await project(t);
  const s = await cli(p.root, ["memory", "add", "token:", "ghp_" + "a1B2".repeat(9), "--agent", "a1"]);
  assert.equal(s.code, 3);
  assert.ok(!s.err.includes("a1B2"), "the secret is never printed");
  await cli(p.root, ["task", "add", "x", "--agent", "a1"]);
  await cli(p.root, ["task", "claim", "1", "--agent", "a1"]);
  assert.equal((await cli(p.root, ["task", "claim", "1", "--agent", "a2"])).code, 4);
  assert.equal((await cli(p.root, ["task", "claim", "1"])).code, 2, "no agent name");
  assert.equal((await cli(p.root, ["task", "move", "1"], { AGENT_NAME: "a1" })).code, 2);
  assert.equal((await cli(p.root, ["plan", "split"])).code, 2);
  assert.equal((await cli(p.root, ["schedule", "today", "--date", "11/12/2026"])).code, 2);
});

test("every command that changes a file needs an agent name", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "- One item\n");
  const add = await cli(p.root, ["task", "add", "x"]);
  assert.equal(add.code, 2);
  assert.match(add.err, /Say which agent/);
  assert.equal((await cli(p.root, ["plan", "split", "req.md"])).code, 2);
  assert.equal((await cli(p.root, ["plan", "split", "req.md", "--dry-run"])).code, 0, "a dry run changes nothing");
  writeFileSync(join(p.root, ".env"), "X=1\n");
  assert.equal((await cli(p.root, ["plan", "split", ".env"])).code, 3, "a secrets file is refused before the agent check");
  for (const argv of [["memory", "add", "x"], ["handoff", "write", "--summary", "x"], ["schedule", "add", "--time", "09:00", "x"], ["task", "note", "1", "x"]]) {
    assert.equal((await cli(p.root, argv)).code, 2, argv.join(" "));
  }
  assert.equal(readdirSync(p.tasks).length, 0);
});

test("a refused memory fact reports line 1 of the fact", async (t) => {
  const p = await project(t);
  const r = await cli(p.root, ["memory", "add", "db is postgres://u:" + "S3cret99@h/db", "--topic", "Database", "--agent", "a1"]);
  assert.equal(r.code, 3);
  assert.match(r.err, /^Refused: memory:1:\d+ looks like a password in a URL/);
});

test("check reports secrets added by hand, without printing them", async (t) => {
  const p = await project(t);
  const token = "xoxb-" + "123456-".repeat(3);
  writeFileSync(p.memory, `${readText(p.memory)}\n## Slack\n\n- bot token ${token}\n`);
  const r = await cli(p.root, ["check"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /problem: agent-work\/MEMORY\.md:\d+:\d+ looks like a Slack token/);
  assert.ok(!r.out.includes(token));
});

test("check warns about an out-of-date board and an old lock", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.tasks, "T-0001-hand.md"), "# T-0001: Made by hand\n");
  writeFileSync(`${p.memory}.lock`, JSON.stringify({ pid: 1, host: "x", time: Date.now() - 3_600_000 }));
  const r = await cli(p.root, ["check"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /BOARD\.md is out of date/);
  assert.match(r.out, /MEMORY\.md\.lock is an old lock/);
  await cli(p.root, ["board"]);
  assert.doesNotMatch((await cli(p.root, ["check"])).out, /out of date/);
});

test("plan split through the CLI, dry run then real", async (t) => {
  const p = await project(t);
  writeFileSync(join(p.root, "req.md"), "## Site\n\n- Home page [high]\n- Contact form [after 1]\n");
  const dry = await cli(p.root, ["plan", "split", "req.md", "--dry-run"]);
  assert.match(dry.out, /would add\s+Home page {2}\(#site, high\)/);
  assert.match(dry.out, /2 item\(s\): 2 would be added/);
  assert.equal(readdirSync(p.tasks).length, 0);
  const real = await cli(p.root, ["plan", "split", "req.md", "--agent", "planner"]);
  assert.match(real.out, /T-0002 added\s+Contact form {2}\(#site, after T-0001\)/);
});

test("the real binary runs", async (t) => {
  const p = await project(t);
  const r = await spawnCli(p.root, ["status"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Tasks: 0 todo/);
});

test("the source has no network code and no dependencies", () => {
  for (const f of readdirSync(SRC)) {
    const text = readFileSync(join(SRC, f), "utf8");
    assert.doesNotMatch(text, /node:(net|http|https|dgram|tls|dns)|\bfetch\(|XMLHttpRequest|WebSocket/, f);
    for (const m of text.matchAll(/^import .* from "([^"]+)";$/gm)) assert.match(m[1], /^(node:|\.\/)/, `${f} imports ${m[1]}`);
  }
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies, undefined);
});
