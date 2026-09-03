import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SETTINGS,
  TOKEN_PATTERN_SOURCE,
  anonymizeJsonBody,
  anonymizeText,
  detectSensitiveSpans,
  placeholder,
  validAhv,
  validIban,
  validLuhn
} from "../src/anonymizer.js";

function deterministicAliases() {
  const aliases = new Map();
  let next = 0;
  return async (label, value) => {
    const key = `${label}:${value.toLocaleLowerCase()}`;
    if (!aliases.has(key)) {
      const bytes = new Uint8Array(12);
      bytes.fill(++next);
      aliases.set(key, placeholder(label, bytes));
    }
    return aliases.get(key);
  };
}

test("validates Swiss and financial checksums", () => {
  assert.equal(validAhv("756.9217.0769.85"), true);
  assert.equal(validAhv("756.9217.0769.84"), false);
  assert.equal(validIban("CH93 0076 2011 6238 5295 7"), true);
  assert.equal(validIban("CH93 0076 2011 6238 5295 8"), false);
  assert.equal(validLuhn("4111 1111 1111 1111"), true);
  assert.equal(validLuhn("4111 1111 1111 1112"), false);
});

test("detects a multilingual set of structured private values", () => {
  const text = [
    "Frau Maria Rossi",
    "maria.rossi@example.ch",
    "+41 44 123 45 67",
    "CH93 0076 2011 6238 5295 7",
    "756.9217.0769.85",
    "Geburtsdatum: 12.03.1984",
    "Example Legal AG",
    "Bahnhofstrasse 12",
    "password: super-secret-42",
    "192.168.10.24"
  ].join("; ");
  const labels = new Set(detectSensitiveSpans(text).map((span) => span.label));
  for (const label of ["PERSON", "EMAIL", "PHONE", "IBAN", "NATIONAL_ID", "DATE_OF_BIRTH", "COMPANY", "ADDRESS", "SECRET", "IP_ADDRESS"]) {
    assert.ok(labels.has(label), `missing ${label}`);
  }
});

test("uses stable opaque aliases and replaces exact repetitions", async () => {
  const result = await anonymizeText(
    "Email jane@example.com, then repeat jane@example.com.",
    deterministicAliases()
  );
  assert.equal(result.aliases.length, 1);
  assert.equal((result.text.match(new RegExp(TOKEN_PATTERN_SOURCE, "g")) || []).length, 2);
  assert.equal(result.text.includes("jane@example.com"), false);
});

test("anonymizes user text nested in ChatGPT-style JSON without changing metadata", async () => {
  const body = JSON.stringify({
    action: "next",
    conversation_id: "abc-123",
    messages: [{ author: { role: "user" }, content: { content_type: "text", parts: ["Contact Dr. Jane Doe at jane@example.com"] } }]
  });
  const result = await anonymizeJsonBody(body, deterministicAliases(), DEFAULT_SETTINGS);
  assert.equal(result.ok, true);
  const parsed = JSON.parse(result.body);
  assert.equal(parsed.action, "next");
  assert.equal(parsed.conversation_id, "abc-123");
  assert.equal(parsed.messages[0].content.parts[0].includes("jane@example.com"), false);
  assert.ok(result.aliases.length >= 2);
});

test("anonymizes Claude-style prompt JSON and custom terms", async () => {
  const settings = { ...DEFAULT_SETTINGS, customTerms: ["Project Nightingale"] };
  const result = await anonymizeJsonBody(
    JSON.stringify({ prompt: "Tell Project Nightingale to call +41 44 123 45 67", timezone: "Europe/Zurich" }),
    deterministicAliases(),
    settings
  );
  assert.equal(result.ok, true);
  assert.equal(result.body.includes("Project Nightingale"), false);
  assert.equal(result.body.includes("+41 44 123 45 67"), false);
  assert.equal(JSON.parse(result.body).timezone, "Europe/Zurich");
});

test("reports malformed JSON so the caller can fail closed", async () => {
  const result = await anonymizeJsonBody("not json", deterministicAliases());
  assert.equal(result.ok, false);
});

test("an existing alias cannot suppress detection of a new private value", async () => {
  const existing = "⟦PSH_PERSON_AAAAAAAAAAAAAAAA⟧";
  const result = await anonymizeText(
    `${existing} can contact new.private@example.com`,
    deterministicAliases()
  );
  assert.ok(result.text.includes(existing));
  assert.equal(result.text.includes("new.private@example.com"), false);
});

test("scans unknown JSON fields so provider route/schema changes do not expose detectable PII", async () => {
  const result = await anonymizeJsonBody(
    JSON.stringify({ future_turn_schema: { utterance: "Email future@example.com" } }),
    deterministicAliases()
  );
  assert.equal(result.ok, true);
  assert.equal(result.body.includes("future@example.com"), false);
  assert.equal(result.inspected, 1);
});

test("custom terms remain protected when automatic name detection is disabled", async () => {
  const result = await anonymizeText(
    "Discuss Project Nightingale",
    deterministicAliases(),
    { ...DEFAULT_SETTINGS, customTerms: ["Project Nightingale"], categories: { names: false } }
  );
  assert.equal(result.text.includes("Project Nightingale"), false);
});

test("protects common bearer, JWT, cloud, and private-key credentials", async () => {
  const secrets = [
    "Bearer abcdefghijklmnopqrstuvwxyz123456",
    "eyJheader123456789.payload123456789.signature123456789",
    "AKIAIOSFODNN7EXAMPLE",
    "-----BEGIN PRIVATE KEY-----\nprivate-key-material-that-must-not-leak\n-----END PRIVATE KEY-----"
  ].join("\n");
  const result = await anonymizeText(secrets, deterministicAliases());
  assert.equal(result.text.includes("abcdefghijklmnopqrstuvwxyz123456"), false);
  assert.equal(result.text.includes("eyJheader"), false);
  assert.equal(result.text.includes("AKIAIOSFODNN7EXAMPLE"), false);
  assert.equal(result.text.includes("private-key-material"), false);
});

test("does not redact representative legal and ordinary non-PII text", () => {
  const text = "Polizei cited 4A_123/2026 on 2026-09-03. The amount is CHF 1250.";
  assert.deepEqual(detectSensitiveSpans(text), []);
});
