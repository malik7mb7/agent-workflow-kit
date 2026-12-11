// Small helpers shared by every part.

import { relative, sep } from "node:path";
import { WorkflowError, EXIT } from "./fsx.mjs";
import { findSecrets, describeSecrets } from "./secrets.mjs";

const AGENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** The current time. AGENT_WORKFLOW_NOW (ISO date) fixes it for tests and examples. */
export function now(env = process.env) {
  if (env.AGENT_WORKFLOW_NOW) {
    const d = new Date(env.AGENT_WORKFLOW_NOW);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

/** 2026-12-11T09:30:00Z (seconds precision, UTC). */
export function isoStamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** 2026-12-11 09:30 UTC */
export function shortStamp(date) {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function day(date) {
  return date.toISOString().slice(0, 10);
}

export function checkAgent(name) {
  if (!name) throw new WorkflowError("Say which agent you are: --agent <name> or set AGENT_NAME.", EXIT.USAGE);
  if (!AGENT_RE.test(name)) throw new WorkflowError(`Agent name "${name}" is not valid. Use letters, digits, dot, dash or underscore (max 40).`, EXIT.USAGE);
  return name;
}

/**
 * A short name for files and tags. Letters of every script are kept (Arabic headings stay
 * Arabic); accents and Arabic diacritics are removed; everything else becomes a dash.
 */
export function slugify(text, max = 40) {
  const slug = [...String(text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670\u0640]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")]
    .slice(0, max)
    .join("")
    .replace(/-+$/g, "");
  return slug || "task";
}

/** A path relative to root, always with forward slashes. */
export function relPath(root, file) {
  return relative(root, file).split(sep).join("/") || ".";
}

/** One line of text: no line breaks, trimmed. */
export function oneLine(text, what = "text") {
  const s = String(text ?? "").trim();
  if (/[\r\n]/.test(s)) throw new WorkflowError(`${what} must be one line.`, EXIT.USAGE);
  return s;
}

/** Refuse text that contains a secret. The message never repeats the value. */
export function refuseSecrets(text, where) {
  const found = findSecrets(String(text));
  if (found.length) {
    throw new WorkflowError(
      `Refused: ${describeSecrets(found, where)}.\nNothing was written. Remove the secret, and keep secrets in a password manager or an untracked .env file.`,
      EXIT.SECRET,
    );
  }
}

/** Split a list option: repeated flags and comma-separated values both work. */
export function listOption(value) {
  if (value == null || value === true) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((v) => String(v).split(",")).map((v) => v.trim()).filter(Boolean);
}

/** Escape text for a Markdown table cell. */
export function cell(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

export function unescapeCell(text) {
  return String(text).replace(/\\([\\|])/g, "$1");
}
