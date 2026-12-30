import {
  DEFAULT_SETTINGS,
  TOKEN_PATTERN_SOURCE,
  anonymizeFormUrlEncodedBody,
  anonymizeJsonBody,
  normalizeValue,
  placeholder
} from "./anonymizer.js";

export const SETTINGS_KEY = "privacyShieldSettings";
export const VAULT_KEY = "privacyShieldVaultV1";
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_VAULT_ENTRIES = 10_000;
export const DEFAULT_VAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Restoring happens on every render. Recording each use would rewrite the whole vault.
export const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
export const MAX_CUSTOM_TERMS = 100;
export const MAX_CUSTOM_TERM_LENGTH = 200;
export const MAX_TOKENS_PER_LOOKUP = 500;

export const ALLOWED_HOSTS = new Set([
  "chatgpt.com",
  "chat.openai.com",
  "claude.ai",
  "gemini.google.com",
  "chat.mistral.ai"
]);

export const TOKEN_PATTERN = new RegExp(`^${TOKEN_PATTERN_SOURCE}$`);

// Hosts that only receive file uploads from a provider page.
const UPLOAD_HOSTS = new Map([["content-push.googleapis.com", "google"]]);

export function providerFamily(hostname) {
  if (hostname === "chatgpt.com" || hostname === "chat.openai.com") return "openai";
  if (hostname === "claude.ai") return "anthropic";
  if (hostname === "gemini.google.com") return "google";
  if (hostname === "chat.mistral.ai") return "mistral";
  return null;
}

export function completeSettings(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const categories = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS.categories).map((key) => [key, source.categories?.[key] !== false])
  );
  const rawMax = Number(source.maxVaultEntries);
  const maxVaultEntries = Number.isFinite(rawMax)
    ? Math.max(100, Math.min(10_000, Math.floor(rawMax)))
    : MAX_VAULT_ENTRIES;
  return {
    enabled: source.enabled !== false,
    failClosed: source.failClosed !== false,
    blockUploads: source.blockUploads !== false,
    retention: source.retention === "persistent" ? "persistent" : "session",
    maxVaultEntries,
    customTerms: Array.isArray(source.customTerms)
      ? source.customTerms
          .filter((term) => typeof term === "string")
          .map((term) => term.trim().slice(0, MAX_CUSTOM_TERM_LENGTH))
          .filter(Boolean)
          .slice(0, MAX_CUSTOM_TERMS)
      : [],
    categories
  };
}

// "Keep on this device" means until the person clears it: an expired or missing
// mapping leaves an alias in an old conversation that can never be read again.
export function vaultOptionsFor(areaName, settings) {
  return {
    maxEntries: settings.maxVaultEntries,
    ttlMs: areaName === "local" ? 0 : DEFAULT_VAULT_TTL_MS
  };
}

export function validMapping(mapping) {
  return Boolean(
    mapping
    && typeof mapping.scope === "string"
    && mapping.scope.length > 0
    && mapping.scope.length <= 512
    && typeof mapping.label === "string"
    && typeof mapping.normalized === "string"
    && typeof mapping.value === "string"
    && typeof mapping.placeholder === "string"
    && TOKEN_PATTERN.test(mapping.placeholder)
  );
}

function extractGeminiConversationId(body) {
  if (typeof body !== "string" || !/(?:^|&)f\.req=/.test(body)) return null;
  try {
    const params = new URLSearchParams(body);
    const freq = params.get("f.req");
    if (!freq) return null;
    const match = freq.match(/\bc_([A-Za-z0-9_-]{8,64})\b/);
    return match ? `c_${match[1]}` : null;
  } catch {
    return null;
  }
}

function extractPathConversationId(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const match = parsed.pathname.match(/\/(?:c|chat|chat_conversations|conversations|app)\/([A-Za-z0-9_-]{8,128})(?:\/|$)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function conversationScope(url, body, tabId, pageUrl = "") {
  let hostname = "unknown";
  try {
    hostname = new URL(url).hostname;
  } catch {
    try {
      if (pageUrl) hostname = new URL(pageUrl).hostname;
    } catch {
      // Keep fallback hostname.
    }
  }

  if (typeof body === "string") {
    try {
      const payload = JSON.parse(body);
      if (payload && typeof payload === "object") {
        const keys = [
          "conversation_id",
          "conversationId",
          "chat_conversation_uuid",
          "chatConversationUuid",
          "chatId",
          "chat_id"
        ];
        for (const key of keys) {
          if (typeof payload[key] === "string" && payload[key].trim()) {
            return `${hostname}:${payload[key].trim().slice(0, 256)}`;
          }
        }
      }
    } catch {
      // Non-JSON bodies (such as Gemini f.req) fall through to form/URL extraction.
    }

    const geminiId = extractGeminiConversationId(body);
    if (geminiId) return `${hostname}:${geminiId}`;
  }

  const targetId = extractPathConversationId(url);
  if (targetId) return `${hostname}:${targetId}`;

  const pageId = extractPathConversationId(pageUrl);
  if (pageId) return `${hostname}:${pageId}`;

  return `${hostname}:tab:${tabId ?? "unknown"}`;
}

function scopeValueKey(scope, normalized) {
  return `${scope}\0${normalized}`;
}

export class IndexedVault {
  constructor(
    mappings = [],
    { maxEntries = MAX_VAULT_ENTRIES, ttlMs = DEFAULT_VAULT_TTL_MS, now = () => Date.now() } = {}
  ) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.ttlMs = Math.max(0, ttlMs);
    this.now = now;
    this.byPlaceholder = new Map();
    this.byScopeValue = new Map();
    this.byScope = new Map();

    const current = this.now();
    const valid = (Array.isArray(mappings) ? mappings : [])
      .filter(validMapping)
      .map((entry) => {
        const createdAt = Number.isFinite(entry.createdAt) ? entry.createdAt : current;
        const lastUsedAt = Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : createdAt;
        return {
          scope: entry.scope,
          label: entry.label,
          normalized: entry.normalized,
          value: entry.value,
          placeholder: entry.placeholder,
          createdAt,
          lastUsedAt
        };
      })
      .sort((left, right) => left.lastUsedAt - right.lastUsedAt || left.createdAt - right.createdAt);

    for (const entry of valid) {
      this._insert(entry);
    }
    this.pruneExpired(current);
    this.enforceCapacity();
  }

  get size() {
    return this.byPlaceholder.size;
  }

  _insert(entry) {
    const existingByToken = this.byPlaceholder.get(entry.placeholder);
    if (existingByToken) this._removeEntry(existingByToken);

    const svKey = scopeValueKey(entry.scope, entry.normalized);
    const existingByVal = this.byScopeValue.get(svKey);
    if (existingByVal) this._removeEntry(existingByVal);

    this.byPlaceholder.set(entry.placeholder, entry);
    this.byScopeValue.set(svKey, entry);
    let scopeSet = this.byScope.get(entry.scope);
    if (!scopeSet) {
      scopeSet = new Set();
      this.byScope.set(entry.scope, scopeSet);
    }
    scopeSet.add(entry.placeholder);
  }

  _removeEntry(entry) {
    this.byPlaceholder.delete(entry.placeholder);
    const svKey = scopeValueKey(entry.scope, entry.normalized);
    if (this.byScopeValue.get(svKey) === entry) {
      this.byScopeValue.delete(svKey);
    }
    const scopeSet = this.byScope.get(entry.scope);
    if (scopeSet) {
      scopeSet.delete(entry.placeholder);
      if (scopeSet.size === 0) this.byScope.delete(entry.scope);
    }
  }

  _touch(entry, timestamp) {
    const stale = timestamp - entry.lastUsedAt >= TOUCH_INTERVAL_MS;
    if (stale) entry.lastUsedAt = timestamp;
    this.byPlaceholder.delete(entry.placeholder);
    this.byPlaceholder.set(entry.placeholder, entry);
    return stale;
  }

  pruneExpired(timestamp = this.now()) {
    if (this.ttlMs <= 0) return 0;
    let removed = 0;
    for (const entry of [...this.byPlaceholder.values()]) {
      if (timestamp - entry.lastUsedAt > this.ttlMs) {
        this._removeEntry(entry);
        removed += 1;
      }
    }
    return removed;
  }

  enforceCapacity() {
    let removed = 0;
    while (this.byPlaceholder.size > this.maxEntries) {
      const oldestKey = this.byPlaceholder.keys().next().value;
      const oldest = this.byPlaceholder.get(oldestKey);
      if (!oldest) break;
      this._removeEntry(oldest);
      removed += 1;
    }
    return removed;
  }

  migrateScope(fromScope, toScope) {
    if (!fromScope || !toScope || fromScope === toScope) return false;
    const sourceSet = this.byScope.get(fromScope);
    if (!sourceSet || sourceSet.size === 0) return false;

    const toMigrate = [...sourceSet].map((token) => this.byPlaceholder.get(token)).filter(Boolean);
    for (const entry of toMigrate) {
      this._removeEntry(entry);
      const targetKey = scopeValueKey(toScope, entry.normalized);
      if (!this.byScopeValue.has(targetKey)) {
        entry.scope = toScope;
        this._insert(entry);
      }
    }
    return true;
  }

  getOrCreateAlias(scope, label, value, placeholderFactory = placeholder, timestamp = this.now()) {
    const normalized = normalizeValue(value);
    const existing = this.byScopeValue.get(scopeValueKey(scope, normalized));
    if (existing) {
      const touched = this._touch(existing, timestamp);
      return { placeholder: existing.placeholder, created: false, touched };
    }

    const created = {
      scope,
      label,
      normalized,
      value,
      placeholder: placeholderFactory(label),
      createdAt: timestamp,
      lastUsedAt: timestamp
    };
    this._insert(created);
    this.pruneExpired(timestamp);
    this.enforceCapacity();
    return { placeholder: created.placeholder, created: true, touched: true };
  }

  // With `family`, only aliases created on that provider are resolved, so text
  // copied from one provider is not revealed to the page of another.
  resolveTokens(tokens, timestamp = this.now(), family = null) {
    const replacements = {};
    let touched = false;
    for (const token of tokens) {
      if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) continue;
      const entry = this.byPlaceholder.get(token);
      if (!entry) continue;
      if (family && providerFamily(entry.scope.split(":", 1)[0]) !== family) continue;
      if (this.ttlMs > 0 && timestamp - entry.lastUsedAt > this.ttlMs) {
        this._removeEntry(entry);
        touched = true;
        continue;
      }
      if (this._touch(entry, timestamp)) touched = true;
      replacements[token] = entry.value;
    }
    return { replacements, touched };
  }

  clearScope(scope) {
    const scopeSet = this.byScope.get(scope);
    if (!scopeSet || scopeSet.size === 0) return 0;
    const entries = [...scopeSet].map((token) => this.byPlaceholder.get(token)).filter(Boolean);
    for (const entry of entries) {
      this._removeEntry(entry);
    }
    return entries.length;
  }

  clearAll() {
    const count = this.byPlaceholder.size;
    this.byPlaceholder.clear();
    this.byScopeValue.clear();
    this.byScope.clear();
    return count;
  }

  stats() {
    const scopes = [];
    for (const [scope, tokens] of this.byScope.entries()) {
      let lastUsedAt = 0;
      for (const token of tokens) {
        const entry = this.byPlaceholder.get(token);
        if (entry && entry.lastUsedAt > lastUsedAt) lastUsedAt = entry.lastUsedAt;
      }
      scopes.push({ scope, count: tokens.size, lastUsedAt });
    }
    scopes.sort((left, right) => right.lastUsedAt - left.lastUsedAt || left.scope.localeCompare(right.scope));
    return {
      total: this.byPlaceholder.size,
      maxEntries: this.maxEntries,
      scopes
    };
  }

  serialize() {
    return { mappings: [...this.byPlaceholder.values()] };
  }
}

function isFormEncodedRequest(body, contentType, hostname, bodyKind) {
  if (bodyKind === "form") return true;
  if (typeof contentType === "string" && contentType.toLowerCase().includes("application/x-www-form-urlencoded")) {
    return true;
  }
  if (providerFamily(hostname) === "google" && typeof body === "string" && /(?:^|&)f\.req=/.test(body)) {
    return true;
  }
  return false;
}

export async function sanitizePayload({
  url,
  pageUrl,
  method,
  body,
  contentType = "",
  bodyKind = "json",
  uploadRequest = false,
  tabId,
  settings,
  vault,
  now = () => Date.now(),
  placeholderFactory = placeholder
}) {
  let page;
  try {
    page = new URL(pageUrl);
  } catch {
    throw new Error("Privacy Shield rejected a request from an unsupported page.");
  }
  if (page.protocol !== "https:" || !ALLOWED_HOSTS.has(page.hostname)) {
    throw new Error("Privacy Shield rejected a request from an unsupported page.");
  }

  let target;
  try {
    target = new URL(url, page.href);
  } catch {
    throw new Error("Privacy Shield rejected an invalid target URL.");
  }
  const targetFamily = providerFamily(target.hostname)
    ?? (uploadRequest ? UPLOAD_HOSTS.get(target.hostname) : null);
  if (target.protocol !== "https:" || !targetFamily || targetFamily !== providerFamily(page.hostname)) {
    throw new Error("Privacy Shield rejected a cross-origin or unsupported target URL.");
  }
  if (String(method).toUpperCase() !== "POST") {
    throw new Error("Privacy Shield rejected a non-POST sanitization request.");
  }

  const current = completeSettings(settings);
  if (!current.enabled) {
    return { ok: true, passThrough: true, body, aliases: [], inspected: 0, disabled: true, vaultChanged: false };
  }

  // ChatGPT announces a file with a small JSON request, then sends the content to
  // a storage host that this extension has no access to.
  const uploadStart = bodyKind === "upload-start";
  const upload = bodyKind === "upload" || uploadRequest;
  if ((upload || uploadStart) && current.blockUploads) {
    const error = new Error(
      "Privacy Shield blocked a file upload because it cannot scan files. Turn off Block file uploads in the popup to allow it."
    );
    error.code = "UPLOAD_BLOCKED";
    throw error;
  }
  if (upload) {
    return {
      ok: true,
      passThrough: true,
      body: null,
      aliases: [],
      inspected: 0,
      warning: "upload_not_scanned",
      vaultChanged: false
    };
  }

  if (typeof body !== "string" || new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
    if (current.failClosed) {
      throw new Error("Privacy Shield blocked an unreadable or oversized chat request.");
    }
    return {
      ok: true,
      passThrough: typeof body !== "string",
      body,
      aliases: [],
      inspected: 0,
      warning: "uninspected",
      vaultChanged: false
    };
  }

  const timestamp = now();
  const scope = conversationScope(target.href, body, tabId, page.href);
  const temporaryScope = `${target.hostname}:tab:${tabId ?? "unknown"}`;
  let vaultChanged = vault.pruneExpired(timestamp) > 0;
  if (scope !== temporaryScope && vault.migrateScope(temporaryScope, scope)) {
    vaultChanged = true;
  }

  const aliasFor = async (label, value) => {
    const res = vault.getOrCreateAlias(scope, label, value, placeholderFactory, timestamp);
    if (res.created || res.touched) vaultChanged = true;
    return res.placeholder;
  };

  const formEncoded = isFormEncodedRequest(body, contentType, target.hostname, bodyKind);
  const result = formEncoded
    ? await anonymizeFormUrlEncodedBody(body, aliasFor, current)
    : await anonymizeJsonBody(body, aliasFor, current);

  if (!result.ok) {
    if (current.failClosed) {
      throw new Error(`Privacy Shield blocked the request. ${result.reason}`);
    }
    return {
      ok: true,
      body,
      aliases: [],
      inspected: 0,
      warning: result.reason,
      vaultChanged
    };
  }

  return {
    ...result,
    ...(uploadStart ? { warning: "upload_not_scanned" } : {}),
    scope,
    vaultChanged
  };
}
