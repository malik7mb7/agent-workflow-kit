// HANDOFF.md: what the last session did and what the next one should do. Newest entry first.

import { readText, updateFile, WorkflowError, EXIT } from "./fsx.mjs";
import { shortStamp, oneLine, refuseSecrets, checkAgent } from "./util.mjs";
import { normalizeId } from "./tasks.mjs";

export const HANDOFF_MARKER = "<!-- entries: newest first -->";
const DEFAULT_KEEP = 20;

export function handoffTemplate() {
  return [
    "# Handoff",
    "",
    "Each agent adds an entry here at the end of a session, newest first.",
    "Read the top entry before you start work. Never write passwords, keys or tokens here.",
    "",
    HANDOFF_MARKER,
    "",
  ].join("\n");
}

/** Build one entry. Every list is a list of one-line strings. */
export function renderEntry({ agent, when, summary, done = [], next = [], blocked = [], files = [], tasks = [] }) {
  const out = [`## ${shortStamp(when)} · ${agent}`, "", `**Summary:** ${summary}`, ""];
  const section = (title, items) => {
    if (!items.length) return;
    out.push(`**${title}**`, "", ...items.map((i) => `- ${i}`), "");
  };
  section("Done", done);
  section("Next", next);
  section("Blocked or open questions", blocked);
  section("Files touched", files.map((f) => `\`${f.replace(/`/g, "")}\``));
  if (tasks.length) out.push(`**Tasks:** ${tasks.join(", ")}`, "");
  return out.join("\n");
}

/** Split HANDOFF.md into its intro (up to and including the marker) and its entries. */
export function splitEntries(text) {
  const src = text || handoffTemplate();
  const idx = src.indexOf(HANDOFF_MARKER);
  let intro;
  let rest;
  if (idx === -1) {
    // Hand-made file without the marker: entries start at the first heading that looks like
    // an entry ("## <when> · <agent>"). Other headings, such as "## How we use this", stay
    // in the intro and are never archived.
    const m = src.match(/^## .*·\s*\S+\s*$/m);
    intro = m ? src.slice(0, m.index).replace(/\s+$/, "") : src.replace(/\s+$/, "");
    rest = m ? src.slice(m.index) : "";
  } else {
    intro = src.slice(0, idx + HANDOFF_MARKER.length);
    rest = src.slice(idx + HANDOFF_MARKER.length);
  }
  const entries = rest
    .split(/^(?=## )/m)
    .map((e) => e.trim())
    .filter((e) => e.startsWith("## "));
  return { intro, entries };
}

export function entryAgent(entry) {
  const m = entry.match(/^## .*· *(\S+)\s*$/m);
  return m ? m[1] : "";
}

export async function writeHandoff(p, input, { when = new Date(), keep = DEFAULT_KEEP } = {}) {
  const agent = checkAgent(input.agent);
  const summary = oneLine(input.summary, "Summary");
  if (!summary) throw new WorkflowError("A handoff needs a --summary.", EXIT.USAGE);
  const clean = (list, what) => list.map((x) => oneLine(x, what)).filter(Boolean);
  const entry = renderEntry({
    agent,
    when,
    summary,
    done: clean(input.done || [], "Done item"),
    next: clean(input.next || [], "Next item"),
    blocked: clean(input.blocked || [], "Blocked item"),
    files: clean(input.files || [], "File"),
    tasks: (input.tasks || []).map(normalizeId),
  });
  refuseSecrets(entry, "handoff");
  let archived = [];
  await updateFile(p.handoff, (text) => {
    const { intro, entries } = splitEntries(text);
    const all = [entry, ...entries];
    archived = all.slice(keep);
    const kept = all.slice(0, keep);
    return `${intro.includes(HANDOFF_MARKER) ? intro : `${intro}\n\n${HANDOFF_MARKER}`}\n\n${kept.join("\n\n")}\n`;
  }, { agent });
  if (archived.length) {
    // Old entries move to archive/HANDOFF-archive.md (newest first there too).
    await updateFile(p.handoffArchive, (text) => {
      const { intro, entries } = splitEntries(text || "# Handoff archive\n\nOlder handoff entries, newest first.\n\n" + HANDOFF_MARKER + "\n");
      return `${intro}\n\n${[...archived, ...entries].join("\n\n")}\n`;
    }, { agent });
  }
  return { entry, archived: archived.length };
}

/** Read entries, newest first. */
export function readHandoff(p, { agent = "", count = 1 } = {}) {
  const { entries } = splitEntries(readText(p.handoff));
  const pick = agent ? entries.filter((e) => entryAgent(e) === agent) : entries;
  return count === Infinity ? pick : pick.slice(0, count);
}
