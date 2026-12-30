import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { anonymizeText, detectSensitiveSpans } from "../src/anonymizer.js";
import { IndexedVault, MAX_VAULT_ENTRIES, completeSettings, sanitizePayload, vaultOptionsFor } from "../src/vault.js";

const DAY = 24 * 60 * 60 * 1000;
const found = (text, settings) => detectSensitiveSpans(text, settings).map((span) => `${span.label}:${text.slice(span.start, span.end)}`);
// CPU time, so that a busy machine does not fail the test.
const cpuMs = (since) => {
  const { user, system } = process.cpuUsage(since);
  return (user + system) / 1000;
};
const token = (index) => `⟦PSH_EMAIL_${String(index).padStart(16, "A")}⟧`;

test("ordinary dates, code, and numbers are left alone", () => {
  for (const text of [
    "Scadenza 01.12.2026 confermata",
    "Released 02-03-2026",
    "interface User { name: string; client: axios instance }",
    "we sent 10 requests sent via proxy",
    "there is only 1 single way to do it",
    "rows 1000 2000 3000 4000",
    "timestamp 1767052800011",
    "const secret = process.env.JWT_SECRET",
    "started at 12:34:56:78 today",
    "std::vector and abc::def::fed"
  ]) assert.deepEqual(found(text), [], text);
});

test("identifiers in request metadata are never rewritten", () => {
  for (let index = 0; index < 20_000; index += 1) {
    const id = randomUUID();
    assert.deepEqual(found(id), [], id);
  }
  // Shapes that used to match the phone and card rules.
  assert.deepEqual(found("aaaaaaaa-0123-4567-8901-abcdefabcdef"), []);
  assert.deepEqual(found("a4000000-0000-4000-8000-000000000002"), []);
});

test("Italian and French street addresses are detected", () => {
  for (const [text, address] of [
    ["Abito in Via Nassa 5, Lugano", "Via Nassa 5"],
    ["sede: Via della Posta 12b", "Via della Posta 12b"],
    ["Piazza Grande 3", "Piazza Grande 3"],
    ["j'habite rue du Lac 12", "rue du Lac 12"],
    ["au 12 rue de la Paix", "12 rue de la Paix"],
    ["at 221 Baker Street", "221 Baker Street"],
    ["12 main street", "12 main street"],
    ["Bahnhofstrasse 12", "Bahnhofstrasse 12"]
  ]) assert.ok(found(text).includes(`ADDRESS:${address}`), `${text} -> ${found(text)}`);
});

test("more credential formats and IPv6 are detected", () => {
  for (const [text, label] of [
    ["GOCSPX-abcdefghijklmnopqrstuvwxyz12", "API_KEY"],
    ["github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz", "API_KEY"],
    [`npm_${"a1B2".repeat(9)}`, "API_KEY"],
    ["whsec_abcdefghijklmnopqrstuvwx", "API_KEY"],
    ["host 2001:db8:85a3::8a2e:370:7334", "IP_ADDRESS"]
  ]) assert.ok(found(text).some((item) => item.startsWith(`${label}:`)), `${text} -> ${found(text)}`);
  const url = "postgres://admin:Sup3rS3cret@db.example.com/x";
  assert.ok(found(url).includes("SECRET:Sup3rS3cret"), String(found(url)));
});

test("partially overlapping matches never leave a tail in cleartext", async () => {
  const text = "write to anna@example.com now please";
  const result = await anonymizeText(text, async (label) => `<${label}>`, { customTerms: ["example.com now"] });
  assert.doesNotMatch(result.text, /now|example|anna/);
});

test("a sensitive value touching an alias is still replaced", async () => {
  const text = `password: ${token(1)}hunter2hunter2`;
  const result = await anonymizeText(text, async () => "<X>");
  assert.doesNotMatch(result.text, /hunter2/);
  assert.ok(result.text.includes(token(1)));
});

test("short names do not rewrite the inside of other words", async () => {
  const result = await anonymizeText("Mr. Li likes Limits. Ask Li.", async (label) => `<${label}>`);
  assert.equal(result.text, "Mr. <PERSON> likes Limits. Ask <PERSON>.");
  const genitive = await anonymizeText("Herr Müller. Müllers Auto.", async (label) => `<${label}>`);
  assert.doesNotMatch(genitive.text, /Müller/);
});

test("hostile and repetitive input stays fast", async () => {
  const inputs = ["a.", "A.", "a-", "A'", "+1", "a@", "1 ", "Ab ", "001", "x:"].map((unit) => unit.repeat(30_000 / unit.length));
  inputs.push("10.1.2.3 GET /index\n".repeat(5000));
  for (const input of inputs) {
    const started = process.cpuUsage();
    await anonymizeText(input, async () => "<X>");
    const elapsed = cpuMs(started);
    assert.ok(elapsed < 2000, `${JSON.stringify(input.slice(0, 12))} took ${elapsed.toFixed(0)} ms`);
  }
});

test("upgrading keeps every mapping of a persistent vault", () => {
  const now = Date.now();
  const stored = Array.from({ length: 5000 }, (_, index) => ({
    scope: `chatgpt.com:conversation-${index}`,
    label: "EMAIL",
    normalized: `v${index}`,
    value: `v${index}`,
    placeholder: token(index),
    createdAt: now - (index % 90) * DAY
  }));
  const vault = new IndexedVault(stored, vaultOptionsFor("local", completeSettings()));
  assert.equal(vault.size, 5000);
  assert.equal(MAX_VAULT_ENTRIES, 10_000);
  vault.pruneExpired(now + 365 * DAY);
  assert.equal(vault.size, 5000);
  assert.ok(vaultOptionsFor("session", completeSettings()).ttlMs > 0);
});

test("restoring repeatedly does not rewrite storage every time", () => {
  let now = 1_000_000;
  const vault = new IndexedVault([], { now: () => now });
  const { placeholder } = vault.getOrCreateAlias("claude.ai:c1", "EMAIL", "a@example.com");
  now += 1000;
  assert.equal(vault.resolveTokens([placeholder]).touched, false);
  now += DAY;
  assert.equal(vault.resolveTokens([placeholder]).touched, true);
});

test("a provider only gets back aliases created on that provider", () => {
  const vault = new IndexedVault();
  const { placeholder } = vault.getOrCreateAlias("claude.ai:c1", "EMAIL", "a@example.com");
  assert.deepEqual(vault.resolveTokens([placeholder], undefined, "openai").replacements, {});
  assert.deepEqual(vault.resolveTokens([placeholder], undefined, "anthropic").replacements, { [placeholder]: "a@example.com" });
});

const upload = {
  url: "https://claude.ai/api/organizations/x/upload",
  pageUrl: "https://claude.ai/new",
  method: "POST",
  body: null,
  bodyKind: "upload",
  uploadRequest: true
};

test("pausing the extension passes uploads through instead of emptying them", async () => {
  const result = await sanitizePayload({ ...upload, settings: { enabled: false }, vault: new IndexedVault() });
  assert.equal(result.disabled, true);
  assert.equal(result.passThrough, true);
});

test("uploads have their own setting, separate from fail closed", async () => {
  const allowed = await sanitizePayload({ ...upload, settings: { failClosed: true, blockUploads: false }, vault: new IndexedVault() });
  assert.equal(allowed.warning, "upload_not_scanned");
  assert.equal(allowed.passThrough, true);
  await assert.rejects(
    sanitizePayload({ ...upload, settings: { failClosed: false }, vault: new IndexedVault() }),
    { code: "UPLOAD_BLOCKED" }
  );
});

test("an unreadable chat body follows fail closed, not the upload setting", async () => {
  const chat = { ...upload, url: "https://claude.ai/api/organizations/x/chat_conversations/y/completion", bodyKind: "unreadable", uploadRequest: false };
  await assert.rejects(sanitizePayload({ ...chat, settings: { blockUploads: false }, vault: new IndexedVault() }), /unreadable/);
});

test("a ChatGPT upload announced as JSON follows the upload setting", async () => {
  const start = {
    url: "https://chatgpt.com/backend-api/files",
    pageUrl: "https://chatgpt.com/",
    method: "POST",
    body: JSON.stringify({ file_name: "anna@example.com.pdf", file_size: 10 }),
    bodyKind: "upload-start",
    contentType: "application/json"
  };
  await assert.rejects(sanitizePayload({ ...start, settings: {}, vault: new IndexedVault() }), { code: "UPLOAD_BLOCKED" });
  const allowed = await sanitizePayload({ ...start, settings: { blockUploads: false }, vault: new IndexedVault() });
  assert.equal(allowed.warning, "upload_not_scanned");
  assert.doesNotMatch(allowed.body, /anna@/);
});

test("a card number is found when the expiry date and CVV follow it", () => {
  for (const text of ["4111 1111 1111 1111 12/28 123", "4111 1111 1111 1111 123", "carta 5555555555554444 09 27"]) {
    assert.ok(found(text).some((item) => item.startsWith("PAYMENT_CARD:")), text);
  }
});

test("npm scopes and annotations are not usernames", () => {
  assert.deepEqual(found("npm i @types/node and @Override here"), []);
  assert.deepEqual(found("ask @liam_dev about it"), ["USERNAME:@liam_dev"]);
});

test("a long list of different values is replaced completely and quickly", async () => {
  const names = Array.from({ length: 8000 }, (_, index) => `user${index}@example.com`);
  const text = `${names.join(", ")} and again user7999@example.com.`;
  const started = process.cpuUsage();
  const result = await anonymizeText(text, async () => "<X>");
  const elapsed = cpuMs(started);
  assert.doesNotMatch(result.text, /user|example/);
  assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)} ms`);
});

test("placeholders are left alone but passwords that look like one are not", () => {
  for (const reference of [
    "password=$DB_PASSWORD", "password: ${{ secrets.DB }}", "password: {{db_password}}", "password: <your-password>",
    'password = os.environ["X_SECRET"]', "secret: process.env.JWT_SECRET;", "password=%DB_PASS%", "secret: env.JWT_SECRET"
  ]) assert.deepEqual(found(reference), [], reference);
  for (const secret of ["$ecretPass99", "$UMMER2024", "<Tr0ub4dor&3", "%Zk82hdkQ", "{x9Kq2mPz", "env.Kq82hdkq", "secrets.Zk82", "{{Winter2024"]) {
    assert.deepEqual(found(`password: ${secret}`), [`SECRET:${secret}`]);
  }
});

test("a phone number next to a UUID is still replaced", () => {
  const id = "550e8400-e29b-41d4-a716-446655440000";
  assert.deepEqual(found(`tel +41 79 123 45 67 ${id}`), ["PHONE:+41 79 123 45 67"]);
  assert.deepEqual(found(`${id} 091 234 56 78`), ["PHONE:091 234 56 78"]);
  assert.deepEqual(found(id), []);
});

test("words before an address do not hide it", () => {
  assert.deepEqual(found("I live on Baker Street 12"), ["ADDRESS:Baker Street 12"]);
  assert.deepEqual(found("He moved to Baker Street 12 yesterday"), ["ADDRESS:Baker Street 12"]);
  assert.deepEqual(found("12 Walton on the Hill Road"), ["ADDRESS:12 Walton on the Hill Road"]);
  for (const address of ["12 New Way", "5 Network Drive", "12 NEW WAY", "Long Way 7", "12 Am Alten Weg", "Am Alten Weg 12", "10 am Baker Street"]) assert.deepEqual(found(address), [`ADDRESS:${address}`]);
  for (const text of ["10 is the only way to do it", "a 500 GB hard drive", "a 500 GB Hard Drive", "2 usb drive", "at 10 am Dr Smith"]) {
    assert.ok(!found(text).some((item) => item.startsWith("ADDRESS")), text);
  }
});

test("addresses are found in every letter case", () => {
  for (const address of ["221B Baker Street", "Baker Street 12", "12 Oak Drive", "12 High Way", "Bahnhofstrasse 12", "45 Park Ave", "Lange Gasse 4"]) {
    for (const value of [address, address.toLowerCase(), address.toUpperCase()]) assert.deepEqual(found(value), [`ADDRESS:${value}`]);
  }
  assert.deepEqual(found("VIA NASSA 5"), ["ADDRESS:VIA NASSA 5"]);
  assert.deepEqual(found("PIAZZA GRANDE 3"), ["ADDRESS:PIAZZA GRANDE 3"]);
});

test("labelled names are found in lowercase and when they start with a type name", () => {
  for (const [label, name] of [
    ["name", "Long John"], ["name", "True Smith"], ["client", "Date Masamune"], ["name", "mario rossi"], ["nome", "mario rossi"], ["surname", "rossi"]
  ]) {
    assert.deepEqual(found(`${label}: ${name}`), [`PERSON:${name}`]);
    assert.deepEqual(found(`(${label}: ${name})`), [`PERSON:${name}`]);
  }
  for (const text of ["name: String", "name: string;", "surname: string;", "nome: varchar", "name: build", "{ client: axios instance }", "name: name of the file"]) {
    assert.deepEqual(found(text), [], text);
  }
});
