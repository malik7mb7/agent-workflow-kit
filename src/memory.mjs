// MEMORY.md: short facts every agent should know, one line each, grouped by topic.

import { readText, updateFile, WorkflowError, EXIT } from "./fsx.mjs";
import { day, oneLine, refuseSecrets, checkAgent } from "./util.mjs";

export const MEMORY_LINE_LIMIT = 200;

/** Lines as an editor counts them: a final newline does not start a new line. */
export function countLines(text) {
  if (!text) return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

export function memoryTemplate() {
  return [
    "# Memory",
    "",
    "Facts every agent should know about this project: one line per fact, grouped by topic.",
    "Keep it short and true. Delete a line when it stops being true. Never write passwords, keys or tokens here.",
    "",
  ].join("\n");
}

function topicTitle(topic) {
  const t = oneLine(topic || "General", "Topic").replace(/^#+\s*/, "");
  if (!t) return "General";
  if (t.length > 60) throw new WorkflowError("Topic is too long (max 60 characters).", EXIT.USAGE);
  return t;
}

const factText = (line) => line.replace(/^\s*[-*]\s+/, "").replace(/\s*_\(\d{4}-\d{2}-\d{2}[^)]*\)_\s*$/, "").trim();
const sameFact = (a, b) => a.toLocaleLowerCase().replace(/\s+/g, " ") === b.toLocaleLowerCase().replace(/\s+/g, " ");

/** Parse into topics: [{ title, start, end }] with line ranges (end exclusive). */
export function parseMemory(text) {
  const lines = (text || memoryTemplate()).split("\n");
  const topics = [];
  lines.forEach((line, i) => {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      if (topics.length) topics[topics.length - 1].end = i;
      topics.push({ title: m[1], start: i, end: lines.length });
    }
  });
  return { lines, topics };
}

/** Every fact: [{ topic, text, line }] (line is 1-based). */
export function listFacts(text) {
  const { lines, topics } = parseMemory(text);
  const facts = [];
  for (const t of topics) {
    for (let i = t.start + 1; i < t.end; i++) {
      if (/^\s*[-*]\s+\S/.test(lines[i])) facts.push({ topic: t.title, text: factText(lines[i]), raw: lines[i].trim(), line: i + 1 });
    }
  }
  return facts;
}

export async function addFact(p, { text, topic, agent, when = new Date() }) {
  checkAgent(agent);
  const fact = oneLine(text, "A memory fact");
  if (!fact) throw new WorkflowError("The fact is empty.", EXIT.USAGE);
  if (fact.length > 300) throw new WorkflowError("Keep a fact under 300 characters. Split it, or link to a document.", EXIT.USAGE);
  const title = topicTitle(topic);
  refuseSecrets(fact, "memory");
  refuseSecrets(title, "memory topic");
  const line = `- ${fact} _(${day(when)}, ${agent})_`;
  let lineCount = 0;
  const result = await updateFile(p.memory, (before) => {
    if (listFacts(before).some((f) => sameFact(f.text, fact))) return { text: null, duplicate: true };
    const { lines, topics } = parseMemory(before);
    const found = topics.find((t) => t.title.toLocaleLowerCase() === title.toLocaleLowerCase());
    if (found) {
      let at = found.end;
      while (at > found.start + 1 && !lines[at - 1].trim()) at--;
      lines.splice(at, 0, line);
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push("", `## ${title}`, "", line);
    }
    const out = `${lines.join("\n").replace(/\s+$/, "")}\n`;
    lineCount = countLines(out);
    return { text: out, duplicate: false };
  }, { agent });
  return { line, topic: title, duplicate: result.duplicate, lineCount, overLimit: lineCount > MEMORY_LINE_LIMIT };
}

/** Remove the one fact that contains `match`. Refuses when no fact or several facts match. */
export async function removeFact(p, { match, agent }) {
  checkAgent(agent);
  const needle = oneLine(match, "Match").toLocaleLowerCase();
  if (!needle) throw new WorkflowError("Say which fact to remove: --match <words>.", EXIT.USAGE);
  return updateFile(p.memory, (before) => {
    const hits = listFacts(before).filter((f) => f.text.toLocaleLowerCase().includes(needle));
    if (!hits.length) throw new WorkflowError(`No fact contains "${match}".`);
    if (hits.length > 1) {
      throw new WorkflowError(`${hits.length} facts contain "${match}". Use more words:\n${hits.map((h) => `  ${h.topic}: ${h.text}`).join("\n")}`, EXIT.USAGE);
    }
    const lines = before.split("\n");
    lines.splice(hits[0].line - 1, 1);
    return { text: lines.join("\n"), removed: hits[0] };
  }, { agent });
}

/** Facts that contain every word of the query (case-insensitive). */
export function searchFacts(p, query) {
  const words = String(query || "").toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return listFacts(readText(p.memory)).filter((f) => {
    const hay = `${f.topic} ${f.text}`.toLocaleLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
