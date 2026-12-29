import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SETTINGS,
  TOKEN_PATTERN_SOURCE,
  anonymizeFormUrlEncodedBody,
  anonymizeJsonBody,
  anonymizeText,
  detectSensitiveSpans,
  placeholder,
  validAhv,
  validCodiceFiscale,
  validGermanSteuerId,
  validIban,
  validLuhn,
  validSwissUid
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

test("validates Italian Codice Fiscale check characters and structure", () => {
  // Valid male CF: Mario Rossi, 01 Aug 1985, Roma (H501) -> check char Q
  assert.equal(validCodiceFiscale("RSSMRA85M01H501Q"), true);
  assert.equal(validCodiceFiscale("rssmra85m01h501q"), true);
  // Valid female CF (day + 40 = 41): Anna Bianchi, 01 Jan 1990, Milano (F205) -> check char W
  assert.equal(validCodiceFiscale("BNCNNA90A41F205W"), true);
  // Valid omocodia CF (last digit '1' replaced with 'M' -> odd[14]: '1'(0) vs 'M'(18), delta +18 -> (120+18)%26 = 8 -> I)
  assert.equal(validCodiceFiscale("RSSMRA85M01H50MI"), true);
  // Invalid check character
  assert.equal(validCodiceFiscale("RSSMRA85M01H501Z"), false);
  assert.equal(validCodiceFiscale("BNCNNA90A41F205N"), false);
  // Invalid day (39 is neither 1..31 nor 41..71)
  assert.equal(validCodiceFiscale("RSSMRA85M39H501Q"), false);
  // Invalid month letter (F is not a valid CF month code)
  assert.equal(validCodiceFiscale("RSSMRA85F01H501Q"), false);
  // Wrong length
  assert.equal(validCodiceFiscale("RSSMRA85M01H501"), false);
});

test("validates German Steuer-ID using ISO 7064 Mod 11,10 and digit distribution rules", () => {
  // Official BZSt test Steuer-IDs (2-duplicate and 3-duplicate forms)
  assert.equal(validGermanSteuerId("86095742719"), true);
  assert.equal(validGermanSteuerId("86 095 742 719"), true);
  assert.equal(validGermanSteuerId("86-095-742-719"), true);
  assert.equal(validGermanSteuerId("65929970489"), true);
  // Invalid check digit
  assert.equal(validGermanSteuerId("86095742718"), false);
  assert.equal(validGermanSteuerId("65929970480"), false);
  // Leading zero is forbidden
  assert.equal(validGermanSteuerId("06095742719"), false);
  // All 10 digits distinct (violates duplicate rule)
  assert.equal(validGermanSteuerId("12345678903"), false);
  // Three consecutive identical digits are forbidden
  assert.equal(validGermanSteuerId("11123456780"), false);
  // Wrong length
  assert.equal(validGermanSteuerId("8609574271"), false);
});

test("validates Swiss UID / MWST modulo-11 check digit", () => {
  assert.equal(validSwissUid("CHE-116.281.710"), true);
  assert.equal(validSwissUid("CHE-105.805.649 MWST"), true);
  assert.equal(validSwissUid("CHE-100.000.012 TVA"), true);
  assert.equal(validSwissUid("CHE116281710"), true);
  // Invalid check digit
  assert.equal(validSwissUid("CHE-116.281.711"), false);
  assert.equal(validSwissUid("CHE-105.805.648 MWST"), false);
  // Remainder === 1 (weighted sum = 1*5 + 1*7 = 12 -> 12 % 11 === 1, never issued)
  assert.equal(validSwissUid("CHE-100.010.000"), false);
  assert.equal(validSwissUid("CHE-100.010.001"), false);
  // Wrong prefix
  assert.equal(validSwissUid("CHF-116.281.710"), false);
});

test("detects a multilingual set of structured private values including CF, Steuer-ID, and Swiss UID", () => {
  const text = [
    "Frau Maria Rossi",
    "maria.rossi@example.ch",
    "+41 44 123 45 67",
    "CH93 0076 2011 6238 5295 7",
    "756.9217.0769.85",
    "RSSMRA85M01H501Q",
    "86 095 742 719",
    "CHE-116.281.710 MWST",
    "Geburtsdatum: 12.03.1984",
    "Example Legal AG",
    "Bahnhofstrasse 12",
    "password: super-secret-42",
    "192.168.10.24"
  ].join("; ");
  const spans = detectSensitiveSpans(text);
  const labels = new Set(spans.map((span) => span.label));
  for (const label of ["PERSON", "EMAIL", "PHONE", "IBAN", "NATIONAL_ID", "TAX_ID", "DATE_OF_BIRTH", "COMPANY", "ADDRESS", "SECRET", "IP_ADDRESS"]) {
    assert.ok(labels.has(label), `missing ${label}`);
  }
  const matchedValues = spans.map((span) => text.slice(span.start, span.end));
  assert.ok(matchedValues.includes("RSSMRA85M01H501Q"), "Codice Fiscale not detected");
  assert.ok(matchedValues.includes("86 095 742 719"), "German Steuer-ID not detected");
  assert.ok(matchedValues.includes("CHE-116.281.710 MWST"), "Swiss UID not detected");
});

test("detects IBANs with tabs, multiple spaces, and line breaks mid-sentence", async () => {
  const text = "Wire to CH93\t0076\n2011  6238\r\n5295 7 today.";
  const result = await anonymizeText(text, deterministicAliases());
  assert.equal(result.aliases.length, 1);
  assert.equal(result.text.includes("CH93"), false);
  assert.equal(result.text.includes("5295"), false);
  assert.equal(result.text.endsWith(" today."), true);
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

test("anonymizes Gemini StreamGenerate f.req form-urlencoded payload and preserves CSRF token", async () => {
  const inner = JSON.stringify([
    ["Please review RSSMRA85M01H501Q and email alice@example.com"],
    null,
    ["c_1234567890abcdef", "r_0001", "rc_0002"]
  ]);
  const freq = JSON.stringify([null, inner]);
  const body = new URLSearchParams({
    "f.req": freq,
    at: "AJo1Pl_csrf_token_keep_me:1712345678901"
  }).toString();

  const result = await anonymizeFormUrlEncodedBody(body, deterministicAliases(), DEFAULT_SETTINGS);
  assert.equal(result.ok, true);
  assert.equal(result.aliases.length, 2);

  const outParams = new URLSearchParams(result.body);
  assert.equal(outParams.get("at"), "AJo1Pl_csrf_token_keep_me:1712345678901");
  const outOuter = JSON.parse(outParams.get("f.req"));
  assert.equal(outOuter[0], null);
  const outInner = JSON.parse(outOuter[1]);
  assert.equal(outInner[0][0].includes("alice@example.com"), false);
  assert.equal(outInner[0][0].includes("RSSMRA85M01H501Q"), false);
  assert.deepEqual(outInner[2], ["c_1234567890abcdef", "r_0001", "rc_0002"]);
});

test("anonymizes Gemini batchexecute f.req payload", async () => {
  const inner = JSON.stringify(["Send invoice to CHE-116.281.710"]);
  const freq = JSON.stringify([[["rpcId1", inner, null, "generic"]]]);
  const body = new URLSearchParams({ "f.req": freq, at: "CSRF_OK" }).toString();

  const result = await anonymizeFormUrlEncodedBody(body, deterministicAliases(), DEFAULT_SETTINGS);
  assert.equal(result.ok, true);
  assert.equal(result.aliases.length, 1);
  const outParams = new URLSearchParams(result.body);
  const outOuter = JSON.parse(outParams.get("f.req"));
  const outInner = JSON.parse(outOuter[0][0][1]);
  assert.equal(outInner[0].includes("CHE-116.281.710"), false);
});

test("fails closed on malformed Gemini f.req outer, inner, or URL-encoded form payloads", async () => {
  const badOuter = await anonymizeFormUrlEncodedBody("f.req=%7Bnot-json&at=123", deterministicAliases());
  assert.equal(badOuter.ok, false);

  const badInner = await anonymizeFormUrlEncodedBody(
    new URLSearchParams({ "f.req": JSON.stringify([null, "[broken-inner-json"]) }).toString(),
    deterministicAliases()
  );
  assert.equal(badInner.ok, false);

  const badEncoding = await anonymizeFormUrlEncodedBody("f.req=%ZZinvalid", deterministicAliases());
  assert.equal(badEncoding.ok, false);

  const notForm = await anonymizeFormUrlEncodedBody("just-plain-garbage", deterministicAliases());
  assert.equal(notForm.ok, false);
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

test("protects common bearer, JWT, cloud, Anthropic, HuggingFace, GitLab, and private-key credentials", async () => {
  const secrets = [
    "Bearer abcdefghijklmnopqrstuvwxyz123456",
    "eyJheader123456789.payload123456789.signature123456789",
    "AKIAIOSFODNN7EXAMPLE",
    "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz",
    "hf_AbCdEfGhIjKlMnOpQrStUvWxYz1234",
    "glpat-AbCdEfGhIjKlMnOpQrStUvWx",
    "-----BEGIN PRIVATE KEY-----\nprivate-key-material-that-must-not-leak\n-----END PRIVATE KEY-----"
  ].join("\n");
  const result = await anonymizeText(secrets, deterministicAliases());
  assert.equal(result.text.includes("abcdefghijklmnopqrstuvwxyz123456"), false);
  assert.equal(result.text.includes("eyJheader"), false);
  assert.equal(result.text.includes("AKIAIOSFODNN7EXAMPLE"), false);
  assert.equal(result.text.includes("sk-ant-api03"), false);
  assert.equal(result.text.includes("hf_AbCdEf"), false);
  assert.equal(result.text.includes("glpat-AbCdEf"), false);
  assert.equal(result.text.includes("private-key-material"), false);
});

test("does not redact representative legal and ordinary non-PII text", () => {
  const text = "Polizei cited 4A_123/2026 on 2026-09-03. The amount is CHF 1250. Invalid CF RSSMRA85M01H501Z and ID 12345678903.";
  assert.deepEqual(detectSensitiveSpans(text), []);
});
