// Find secrets in text before it is written to a shared file.
// Findings never include the secret value, only its kind and position.
//
// This is a safety net with fixed patterns, not a complete secret scanner:
// it can miss secrets in unusual formats, and it can flag text that is not a secret.

import { basename } from "node:path";

const PATTERNS = [
  ["private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Za-z]{16}\b/g],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g],
  ["GitHub token", /\bgithub_pat_[A-Za-z0-9_]{22,}/g],
  ["GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ["OpenAI API key", /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g],
  ["Hugging Face token", /\bhf_[A-Za-z0-9]{30,}\b/g],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ["Slack webhook", /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+/g],
  ["Stripe key", /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["JSON Web Token", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["Azure storage key", /\b(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/]{20,}={0,2}/g],
];

// Authorization: Basic xxx / Bearer xxx
const AUTH_HEADER = /\b(?:Authorization\s*:\s*)?(Basic|Bearer)\s+([A-Za-z0-9+/._~-]{16,}={0,2})/g;

// scheme://user:password@host
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]+)@/gi;

// mysql -uroot -pSECRET
const MYSQL_PASSWORD = /\bmysql(?:dump|admin)?\b[^\n]*?\s-p(?!\s)([^\s]{4,})/g;

// Environment-style assignment: DB_PASS=..., PGPASSWORD=..., export API_KEY=...
const ENV_ASSIGNMENT = /\b([A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|PASS|PWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY))\s*=\s*["']?([^\s"'`]+)/g;

// password = value, api_key: value, "token": "value" (also with a full-width colon)
const ASSIGNMENT =
  /(?:^|[^A-Za-z0-9_])(passw(?:or)?d|pass|pwd|passphrase|secret|client[_-]?secret|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token)["']?(\s*(?:=>|=|:|：)\s*)["'`]?([^\s"'`,;]+)(.*)$/gim;

// Arabic: كلمة المرور: ... / كلمة السر = ... / كلمة المرور هي ...
const ARABIC_ASSIGNMENT = /(كلمة\s+(?:المرور|السر)|الرمز\s+السري)(\s*(?:[:=：]|هي)\s*)["'`]?([^\s"'`,;،]+)(.*)$/gm;

const PLACEHOLDER = /^(?:<[^>]*>?|\[[^\]]*\]?|\{[^}]*\}?|\$.*|%[A-Za-z_]+%|\*+|x+|X+|\.{2,}|…|redacted|hidden|example|placeholder|changeme|none|null|nil|undefined|empty|required|optional|mandatory|needed|unset|set|yes|no|true|false|on|off|env|your[-_a-z]*|my[-_a-z]*|password|passwd|secret|token|pass)$/i;

// Words that follow "password:" in ordinary prose.
const PROSE_WORDS = new Set([
  "required", "optional", "mandatory", "needed", "missing", "provided", "unknown", "unchanged", "changed", "disabled", "enabled",
  "rotated", "reset", "expired", "invalid", "valid", "stored", "hashed", "encrypted", "removed", "added", "updated", "see",
  "use", "uses", "used", "ask", "same", "default", "blank", "protected", "managed", "generated", "strong", "weak",
]);

function trimValue(value) {
  return value.replace(/^["'`]+/, "").replace(/["'`.,;:!?)\]}]+$/, "");
}

/** Code, paths and references, not literal values: config.apiKey, getPassword(, os.environ[, /var/www, ${{ ... }}. */
function isReference(v) {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+(?:\(|\[|$)/.test(v) || /[([]/.test(v) || /^[/~.]/.test(v) || /^\$/.test(v) || /^\\/.test(v);
}

/** Words joined by dashes or underscores, all lower case: refresh-flow, rotated-2026. */
function isSlug(v) {
  return /^[a-z\u0600-\u06FF]+(?:[-_][a-z0-9\u0600-\u06FF]+)+$/.test(v) || /^[\u0600-\u06FF]+(?:[-_][\u0600-\u06FF]+)*$/.test(v);
}

function strong(v) {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length;
  return v.length >= 10 && classes >= 3;
}

/**
 * Decide whether the value after "password:" or "password=" is a real secret.
 * `rest` is the text after the value on the same line.
 */
function isSecretValue(raw, sep, rest) {
  const v = trimValue(raw);
  if (v.length < 4 || PLACEHOLDER.test(v) || isReference(v) || /^T-\d+$/i.test(v)) return false;
  if (/^[\u0600-\u06FF]+$/.test(v)) return false;
  const last = !/[\p{L}\p{N}]/u.test(rest.replace(/[`*_]/g, ""));
  const code = /=/.test(sep);
  if (code) {
    // password=..., key = "...": a literal value in code or config.
    return v.length >= 6 && (/\d/.test(v) || /[A-Z]/.test(v) || /[^A-Za-z0-9]/.test(v) || v.length >= 10);
  }
  // password: ... in prose.
  if (isSlug(v)) return false;
  if (!last) return strong(v);
  if (/\d/.test(v) || /[A-Z]/.test(v.slice(1)) || /[^A-Za-z0-9]/.test(v)) return v.length >= 6;
  if (/^[A-Za-z]+$/.test(v)) return v.length >= 8 && !PROSE_WORDS.has(v.toLowerCase());
  return false;
}

function position(text, index) {
  const before = text.slice(0, index);
  const line = before.split("\n").length;
  return { line, column: index - before.lastIndexOf("\n") };
}

/** Return [{ kind, line, column }] for every likely secret in text. Values are never returned. */
export function findSecrets(input) {
  const text = String(input).replace(/\r\n/g, "\n");
  const found = [];
  const add = (kind, index) => found.push({ kind, ...position(text, index) });
  for (const [kind, re] of PATTERNS) {
    for (const m of text.matchAll(re)) add(kind, m.index);
  }
  for (const m of text.matchAll(AUTH_HEADER)) {
    if (!PLACEHOLDER.test(m[2]) && /\d/.test(m[2])) add(`${m[1]} authorization`, m.index);
  }
  for (const m of text.matchAll(URL_CREDENTIALS)) {
    const v = trimValue(m[1]);
    if (v.length >= 3 && !PLACEHOLDER.test(v)) add("password in a URL", m.index);
  }
  for (const m of text.matchAll(MYSQL_PASSWORD)) {
    if (!PLACEHOLDER.test(m[1])) add("MySQL password", m.index);
  }
  for (const m of text.matchAll(ENV_ASSIGNMENT)) {
    const v = trimValue(m[2]);
    if (v.length >= 4 && !PLACEHOLDER.test(v) && !isReference(v)) add(`${m[1]} value`, m.index);
  }
  for (const m of text.matchAll(ASSIGNMENT)) {
    if (isSecretValue(m[3], m[2], m[4])) add(`${m[1].toLowerCase()} value`, m.index + m[0].indexOf(m[1]));
  }
  for (const m of text.matchAll(ARABIC_ASSIGNMENT)) {
    if (isSecretValue(m[3], m[2].replace("هي", ":"), m[4])) add("password value", m.index);
  }
  // One report per line is enough.
  const seen = new Set();
  return found
    .sort((a, b) => a.line - b.line || a.column - b.column)
    .filter((f) => {
      if (seen.has(f.line)) return false;
      seen.add(f.line);
      return true;
    });
}

/** Describe findings for a message. Never includes the value. */
export function describeSecrets(findings, where = "text") {
  return findings.map((f) => `${where}:${f.line}:${f.column} looks like a ${f.kind}`).join("\n");
}

const SECRET_FILE_NAMES = [
  /^\.env(\..*)?$/i,
  /^.*\.(pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|ppk)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.?(npmrc|pypirc|netrc|git-credentials|htpasswd|pgpass)$/i,
  /^credentials(\.json)?$/i,
  /^secrets?(\..*)?$/i,
  /^service[-_]?account.*\.json$/i,
];

/** True when a file name looks like a secrets file that must never be opened. */
export function isSecretFileName(path) {
  const name = basename(String(path).replace(/\\/g, "/"));
  if (/^\.env\.(example|sample|template|dist)$/i.test(name)) return false;
  return SECRET_FILE_NAMES.some((re) => re.test(name));
}
