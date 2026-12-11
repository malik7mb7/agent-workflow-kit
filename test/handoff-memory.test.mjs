import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { project, WHEN } from "./helpers.mjs";
import { readText, EXIT } from "../src/fsx.mjs";
import { writeHandoff, readHandoff, splitEntries, handoffTemplate, HANDOFF_MARKER } from "../src/handoff.mjs";
import { addFact, removeFact, searchFacts, listFacts } from "../src/memory.mjs";

const secret = (e) => e.exitCode === EXIT.SECRET;

test("handoff entries are newest first and keep every part", async (t) => {
  const p = await project(t);
  await writeHandoff(p, { agent: "a1", summary: "First", done: ["x"] }, { when: WHEN });
  await writeHandoff(p, {
    agent: "a2", summary: "Second", done: ["built it"], next: ["test it"], blocked: ["need a decision on colours"],
    files: ["src/app.js"], tasks: ["1", "T-0002"],
  }, { when: new Date("2026-12-11T15:00:00Z") });
  const [top] = readHandoff(p);
  assert.equal(top, [
    "## 2026-12-11 15:00 UTC · a2", "", "**Summary:** Second", "",
    "**Done**", "", "- built it", "",
    "**Next**", "", "- test it", "",
    "**Blocked or open questions**", "", "- need a decision on colours", "",
    "**Files touched**", "", "- `src/app.js`", "",
    "**Tasks:** T-0001, T-0002",
  ].join("\n"));
  assert.equal(readHandoff(p, { count: Infinity }).length, 2);
  assert.match(readHandoff(p, { agent: "a1" })[0], /First/);
  assert.equal(readHandoff(p, { agent: "nobody" }).length, 0);
  assert.ok(readText(p.handoff).startsWith(handoffTemplate().trimEnd()));
});

test("handoff refuses secrets and writes nothing", async (t) => {
  const p = await project(t);
  const before = readText(p.handoff);
  await assert.rejects(writeHandoff(p, { agent: "a1", summary: "Deployed", done: ["server password: " + "Pa55word!"] }), secret);
  await assert.rejects(writeHandoff(p, { agent: "a1", summary: "x", files: ["-----BEGIN " + "OPENSSH PRIVATE KEY-----"] }), secret);
  assert.equal(readText(p.handoff), before);
});

test("handoff needs an agent and a one-line summary", async (t) => {
  const p = await project(t);
  await assert.rejects(writeHandoff(p, { summary: "x" }), /Say which agent/);
  await assert.rejects(writeHandoff(p, { agent: "a1", summary: "" }), /needs a --summary/);
  await assert.rejects(writeHandoff(p, { agent: "a1", summary: "a\nb" }), /one line/);
});

test("old handoff entries move to the archive", async (t) => {
  const p = await project(t);
  for (let i = 1; i <= 5; i++) await writeHandoff(p, { agent: "a1", summary: `entry ${i}` }, { when: WHEN, keep: 3 });
  const kept = readHandoff(p, { count: Infinity });
  assert.deepEqual(kept.map((e) => e.match(/entry \d/)[0]), ["entry 5", "entry 4", "entry 3"]);
  const archived = splitEntries(readText(p.handoffArchive)).entries;
  assert.deepEqual(archived.map((e) => e.match(/entry \d/)[0]), ["entry 2", "entry 1"]);
});

test("a hand-written HANDOFF.md without the marker still works", async (t) => {
  const p = await project(t);
  writeFileSync(p.handoff, "# Handoff\n\n## Monday · person\n\nDid things.\n");
  await writeHandoff(p, { agent: "a1", summary: "new" }, { when: WHEN });
  const text = readText(p.handoff);
  assert.ok(text.includes(HANDOFF_MARKER));
  const entries = readHandoff(p, { count: Infinity });
  assert.equal(entries.length, 2);
  assert.match(entries[0], /new/);
  assert.match(entries[1], /Did things/);
});

test("memory groups facts by topic and skips duplicates", async (t) => {
  const p = await project(t);
  await addFact(p, { text: "Run tests with npm test.", topic: "Build", agent: "a1", when: WHEN });
  await addFact(p, { text: "Node 22 or newer.", topic: "build", agent: "a2", when: WHEN });
  await addFact(p, { text: "Prices are in JOD.", agent: "a1", when: WHEN });
  const dup = await addFact(p, { text: "run tests  with NPM test.", topic: "Other", agent: "a2", when: WHEN });
  assert.equal(dup.duplicate, true);
  const text = readText(p.memory);
  assert.match(text, /## Build\n\n- Run tests with npm test\. _\(2026-12-11, a1\)_\n- Node 22 or newer\. _\(2026-12-11, a2\)_\n\n## General\n\n- Prices are in JOD\./);
  assert.deepEqual(listFacts(text).map((f) => f.topic), ["Build", "Build", "General"]);
  assert.deepEqual(searchFacts(p, "build NODE").map((f) => f.text), ["Node 22 or newer."]);
  assert.deepEqual(searchFacts(p, "jod").map((f) => f.topic), ["General"]);
});

test("memory refuses secrets, multi-line text and long facts", async (t) => {
  const p = await project(t);
  const before = readText(p.memory);
  await assert.rejects(addFact(p, { text: "The API key is " + "sk-ant-" + "abcdABCD1234abcdABCD", agent: "a1" }), secret);
  await assert.rejects(addFact(p, { text: "ok", topic: "token=" + "Zz99Zz99Zz", agent: "a1" }), secret);
  await assert.rejects(addFact(p, { text: "a\nb", agent: "a1" }), /one line/);
  await assert.rejects(addFact(p, { text: "x".repeat(301), agent: "a1" }), /under 300/);
  await assert.rejects(addFact(p, { text: "", agent: "a1" }), /empty/);
  await assert.rejects(addFact(p, { text: "fine", topic: "t".repeat(61), agent: "a1" }), /too long/);
  assert.equal(readText(p.memory), before);
});

test("memory remove needs exactly one match", async (t) => {
  const p = await project(t);
  await addFact(p, { text: "Deploy on Fridays is forbidden.", agent: "a1" });
  await addFact(p, { text: "Deploy with the script in tools/.", agent: "a1" });
  await assert.rejects(removeFact(p, { match: "deploy", agent: "a1" }), /2 facts contain/);
  await assert.rejects(removeFact(p, { match: "nothing like this", agent: "a1" }), /No fact contains/);
  const r = await removeFact(p, { match: "fridays", agent: "a1" });
  assert.equal(r.removed.text, "Deploy on Fridays is forbidden.");
  assert.deepEqual(listFacts(readText(p.memory)).map((f) => f.text), ["Deploy with the script in tools/."]);
});

test("memory warns when it grows past 200 lines", async (t) => {
  const p = await project(t);
  let last;
  for (let i = 0; i < 200; i++) last = await addFact(p, { text: `fact number ${i}`, agent: "a1" });
  assert.equal(last.overLimit, true);
});
