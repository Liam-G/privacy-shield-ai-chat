import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SETTINGS, placeholder } from "../src/anonymizer.js";
import {
  IndexedVault,
  conversationScope,
  providerFamily,
  sanitizePayload
} from "../src/vault.js";

function deterministicPlaceholderFactory() {
  let seq = 0;
  return (label) => {
    const bytes = new Uint8Array(12);
    bytes.fill(++seq);
    return placeholder(label, bytes);
  };
}

test("maps supported providers to their provider families", () => {
  assert.equal(providerFamily("chatgpt.com"), "openai");
  assert.equal(providerFamily("chat.openai.com"), "openai");
  assert.equal(providerFamily("claude.ai"), "anthropic");
  assert.equal(providerFamily("gemini.google.com"), "google");
  assert.equal(providerFamily("chat.mistral.ai"), "mistral");
  assert.equal(providerFamily("evil.example.com"), null);
});

test("derives stable conversation scopes across ChatGPT, Claude, Gemini, and Le Chat", () => {
  assert.equal(
    conversationScope("https://chatgpt.com/backend-api/conversation", JSON.stringify({ conversation_id: "conv-12345678" }), 5),
    "chatgpt.com:conv-12345678"
  );
  assert.equal(
    conversationScope("https://claude.ai/api/organizations/org/chat_conversations/uuid-12345678/completion", "{}", 5),
    "claude.ai:uuid-12345678"
  );
  const geminiBody = new URLSearchParams({
    "f.req": JSON.stringify([null, JSON.stringify([["hi"], null, ["c_abcdef123456", "r_1", "rc_1"]])])
  }).toString();
  assert.equal(
    conversationScope(
      "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate",
      geminiBody,
      7,
      "https://gemini.google.com/app/fallback9999"
    ),
    "gemini.google.com:c_abcdef123456"
  );
  assert.equal(
    conversationScope(
      "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate",
      "f.req=%5Bnull%5D",
      7,
      "https://gemini.google.com/app/appconv12345"
    ),
    "gemini.google.com:appconv12345"
  );
  assert.equal(
    conversationScope(
      "https://chat.mistral.ai/api/chat",
      JSON.stringify({ chatId: "mistral-chat-999" }),
      9,
      "https://chat.mistral.ai/chat/mistral-chat-999"
    ),
    "chat.mistral.ai:mistral-chat-999"
  );
  assert.equal(
    conversationScope("https://chat.mistral.ai/api/chat", "{}", 9, "https://chat.mistral.ai/"),
    "chat.mistral.ai:tab:9"
  );
});

test("enforces bounded capacity with true LRU eviction", () => {
  let clock = 1000;
  const factory = deterministicPlaceholderFactory();
  const vault = new IndexedVault([], { maxEntries: 3, ttlMs: 0, now: () => clock });

  const a = vault.getOrCreateAlias("s1", "EMAIL", "a@example.com", factory, ++clock);
  const b = vault.getOrCreateAlias("s1", "EMAIL", "b@example.com", factory, ++clock);
  const c = vault.getOrCreateAlias("s1", "EMAIL", "c@example.com", factory, ++clock);
  assert.equal(vault.size, 3);

  // Touch `a` via resolveTokens so `b` becomes the least recently used entry.
  const resolved = vault.resolveTokens([a.placeholder], ++clock);
  assert.equal(resolved.replacements[a.placeholder], "a@example.com");

  // Adding `d` must evict `b`, keeping `a`, `c`, and `d`.
  const d = vault.getOrCreateAlias("s1", "EMAIL", "d@example.com", factory, ++clock);
  assert.equal(vault.size, 3);
  assert.equal(vault.byPlaceholder.has(a.placeholder), true);
  assert.equal(vault.byPlaceholder.has(b.placeholder), false);
  assert.equal(vault.byPlaceholder.has(c.placeholder), true);
  assert.equal(vault.byPlaceholder.has(d.placeholder), true);
});

test("evicts expired mappings by TTL", () => {
  let clock = 10_000;
  const factory = deterministicPlaceholderFactory();
  const vault = new IndexedVault([], { maxEntries: 100, ttlMs: 5000, now: () => clock });

  const old = vault.getOrCreateAlias("s1", "EMAIL", "old@example.com", factory, clock);
  clock += 6000;
  const fresh = vault.getOrCreateAlias("s1", "EMAIL", "fresh@example.com", factory, clock);

  assert.equal(vault.byPlaceholder.has(old.placeholder), false);
  assert.equal(vault.byPlaceholder.has(fresh.placeholder), true);
  assert.equal(vault.size, 1);
});

test("migrates tab scope to conversation scope with deduplication and supports per-scope clearing", () => {
  let clock = 500;
  const factory = deterministicPlaceholderFactory();
  const vault = new IndexedVault([], { maxEntries: 100, ttlMs: 0, now: () => clock });

  const tabAlias1 = vault.getOrCreateAlias("chatgpt.com:tab:1", "EMAIL", "alice@example.com", factory, ++clock);
  const tabAlias2 = vault.getOrCreateAlias("chatgpt.com:tab:1", "EMAIL", "bob@example.com", factory, ++clock);
  const existingConv = vault.getOrCreateAlias("chatgpt.com:conv-1", "EMAIL", "alice@example.com", factory, ++clock);
  vault.getOrCreateAlias("claude.ai:conv-2", "EMAIL", "carol@example.com", factory, ++clock);

  const migrated = vault.migrateScope("chatgpt.com:tab:1", "chatgpt.com:conv-1");
  assert.equal(migrated, true);
  assert.equal(vault.byScope.has("chatgpt.com:tab:1"), false);
  // Duplicate alice@example.com in tab scope was deduplicated; bob migrated into conv-1.
  assert.equal(vault.byPlaceholder.has(tabAlias1.placeholder), false);
  assert.equal(vault.byPlaceholder.has(existingConv.placeholder), true);
  assert.equal(vault.byPlaceholder.has(tabAlias2.placeholder), true);

  const stats = vault.stats();
  assert.equal(stats.total, 3);
  assert.equal(stats.scopes.length, 2);

  const removed = vault.clearScope("chatgpt.com:conv-1");
  assert.equal(removed, 2);
  assert.equal(vault.size, 1);
  assert.equal(vault.stats().scopes[0].scope, "claude.ai:conv-2");
});

test("sanitizePayload enforces origin boundaries, Gemini form parsing, and fail-closed upload handling", async () => {
  const vault = new IndexedVault([], { maxEntries: 50 });
  const factory = deterministicPlaceholderFactory();

  // Cross-origin rejected
  await assert.rejects(
    sanitizePayload({
      url: "https://claude.ai/api/append_message",
      pageUrl: "https://chatgpt.com/c/12345678",
      method: "POST",
      body: "{}",
      tabId: 1,
      settings: DEFAULT_SETTINGS,
      vault,
      placeholderFactory: factory
    }),
    /cross-origin/i
  );

  // Gemini form-urlencoded sanitization works and stores aliases in vault
  const geminiBody = new URLSearchParams({
    "f.req": JSON.stringify([null, JSON.stringify([["Contact me at gemini.user@example.com"], null, ["c_99887766", "r_1", "rc_1"]])]),
    at: "CSRF_TOKEN"
  }).toString();
  const geminiRes = await sanitizePayload({
    url: "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate",
    pageUrl: "https://gemini.google.com/app/99887766",
    method: "POST",
    body: geminiBody,
    contentType: "application/x-www-form-urlencoded;charset=UTF-8",
    bodyKind: "form",
    tabId: 3,
    settings: DEFAULT_SETTINGS,
    vault,
    placeholderFactory: factory
  });
  assert.equal(geminiRes.ok, true);
  assert.equal(geminiRes.aliases.length, 1);
  assert.equal(geminiRes.scope, "gemini.google.com:c_99887766");
  const resolved = vault.resolveTokens(geminiRes.aliases);
  assert.equal(resolved.replacements[geminiRes.aliases[0]], "gemini.user@example.com");

  // Malformed Gemini f.req fails closed when failClosed is true
  await assert.rejects(
    sanitizePayload({
      url: "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate",
      pageUrl: "https://gemini.google.com/app/99887766",
      method: "POST",
      body: "f.req=%5Bmalformed",
      contentType: "application/x-www-form-urlencoded",
      bodyKind: "form",
      tabId: 3,
      settings: { ...DEFAULT_SETTINGS, failClosed: true },
      vault,
      placeholderFactory: factory
    }),
    /blocked/i
  );

  // Upload blocked when blockUploads is on
  await assert.rejects(
    sanitizePayload({
      url: "https://chat.mistral.ai/api/files",
      pageUrl: "https://chat.mistral.ai/chat/12345678",
      method: "POST",
      body: null,
      contentType: "multipart/form-data",
      bodyKind: "upload",
      uploadRequest: true,
      tabId: 4,
      settings: { ...DEFAULT_SETTINGS, blockUploads: true },
      vault
    }),
    (err) => err.code === "UPLOAD_BLOCKED"
  );

  // Upload allowed with a warning when blockUploads is off
  const uploadWarn = await sanitizePayload({
    url: "https://chat.mistral.ai/api/files",
    pageUrl: "https://chat.mistral.ai/chat/12345678",
    method: "POST",
    body: null,
    contentType: "multipart/form-data",
    bodyKind: "upload",
    uploadRequest: true,
    tabId: 4,
    settings: { ...DEFAULT_SETTINGS, blockUploads: false },
    vault
  });
  assert.equal(uploadWarn.ok, true);
  assert.equal(uploadWarn.passThrough, true);
  assert.equal(uploadWarn.warning, "upload_not_scanned");
});
