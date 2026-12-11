import { test } from "node:test";
import assert from "node:assert/strict";
import { findSecrets, describeSecrets, isSecretFileName } from "../src/secrets.mjs";

// Fake values are built at run time so this file never contains a real-looking token.
const r = (s, n) => s.repeat(n);
const FAKES = {
  "private key": `-----BEGIN ${"RSA"} PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----`,
  "AWS access key": `key ${"AKIA"}${r("ABCD", 4)}`,
  "GitHub token": `use ${"ghp_"}${r("a1B2", 9)}`,
  "GitLab token": `${"glpat-"}${r("x1Y2", 5)}`,
  "Anthropic API key": `${"sk-ant-"}${r("a1b2", 6)}`,
  "OpenAI API key": `${"sk-proj-"}${r("Ab1", 12)}`,
  "Slack token": `${"xoxb-"}${r("12345-", 3)}`,
  "Stripe key": `${"sk_live_"}${r("aB3d", 6)}`,
  "Google API key": `${"AIza"}${r("A", 35)}`,
  "npm token": `${"npm_"}${r("a1", 18)}`,
  "JSON Web Token": `${"eyJ"}${r("hbGci", 3)}.${"eyJ"}${r("zdWIi", 3)}.${r("sig12", 3)}`,
};

for (const [kind, text] of Object.entries(FAKES)) {
  test(`finds a ${kind}`, () => {
    const found = findSecrets(`some text\n${text}\n`);
    assert.ok(found.some((f) => f.kind === kind), `expected ${kind}, got ${JSON.stringify(found)}`);
    assert.equal(found.find((f) => f.kind === kind).line, 2);
  });
}

test("finds passwords in URLs and assignments", () => {
  assert.equal(findSecrets("db: postgres://app:" + "S3cret-pw@db.local/app")[0].kind, "password in a URL");
  assert.ok(findSecrets("password=" + "hunter22").length);
  assert.ok(findSecrets('"api_key": "' + "abc123def456" + '"').length);
  assert.ok(findSecrets("TOKEN: " + "Zq9x-77abc").length);
  assert.ok(findSecrets("client_secret => " + "aaaaaaaaaaaaaaaaaaaa").length);
});

test("finds Arabic password lines", () => {
  assert.ok(findSecrets("كلمة المرور: " + "Abc12345").length);
  assert.ok(findSecrets("كلمة السر = " + "x9y8z7w6").length);
});

test("does not flag placeholders, plain words or normal notes", () => {
  const ok = [
    "password: required",
    "password: <your password>",
    "api_key=${API_KEY}",
    "token: $GITHUB_TOKEN",
    "password=********",
    "secret: changeme",
    "The password reset flow sends an email.",
    "The deploy key is in the team password manager.",
    "token: T-0004",
    "postgres://localhost:5432/app",
    "postgres://app:${DB_PASSWORD}@db/app",
    "Use process.env.API_KEY at runtime: api_key = process.env.API_KEY",
    "sk-short",
    "Run tests with npm test.",
    "Also in Arabic (`كلمة المرور: ...`). Placeholders such as `<your-key>` are allowed.",
    "Assignments such as `password=...`, `api_key: ...` and `\"token\": \"...\"`.",
  ];
  for (const line of ok) assert.deepEqual(findSecrets(line), [], line);
});

test("describeSecrets never includes the value", () => {
  const value = "hunter22-very-secret";
  const msg = describeSecrets(findSecrets(`password=${value}`), "memory");
  assert.match(msg, /memory:1:1 looks like a password value/);
  assert.ok(!msg.includes(value));
});

test("reports each kind once per line, sorted by position", () => {
  const found = findSecrets(`a ${FAKES["GitHub token"]} ${FAKES["GitHub token"]}\nb\npassword=x1x2x3x4`);
  assert.deepEqual(found.map((f) => [f.line, f.kind]), [[1, "GitHub token"], [3, "password value"]]);
});

test("isSecretFileName", () => {
  for (const name of [".env", ".env.local", "prod.pem", "server.key", "id_rsa", "id_ed25519.pub", ".npmrc", "credentials.json", "secrets.yaml", "service-account-1.json", "dir/.env.production"]) {
    assert.equal(isSecretFileName(name), true, name);
  }
  for (const name of [".env.example", ".env.sample", "requirements.md", "SPEC.md", "keyboard.md", "environment.md"]) {
    assert.equal(isSecretFileName(name), false, name);
  }
});
