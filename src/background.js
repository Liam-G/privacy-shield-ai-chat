import {
  DEFAULT_SETTINGS,
  TOKEN_PATTERN_SOURCE,
  anonymizeJsonBody,
  normalizeValue,
  placeholder
} from "./anonymizer.js";

const SETTINGS_KEY = "privacyShieldSettings";
const VAULT_KEY = "privacyShieldVaultV1";
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_MAPPINGS = 10_000;
const MAX_CUSTOM_TERMS = 100;
const MAX_CUSTOM_TERM_LENGTH = 200;
const MAX_TOKENS_PER_LOOKUP = 500;
const ALLOWED_HOSTS = new Set(["chatgpt.com", "chat.openai.com", "claude.ai"]);
const TOKEN_PATTERN = new RegExp(`^${TOKEN_PATTERN_SOURCE}$`);
let vaultQueue = Promise.resolve();

const storageAccessReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
  chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
]);

function completeSettings(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const categories = Object.fromEntries(
    Object.keys(DEFAULT_SETTINGS.categories).map((key) => [key, source.categories?.[key] !== false])
  );
  return {
    enabled: source.enabled !== false,
    failClosed: source.failClosed !== false,
    retention: source.retention === "persistent" ? "persistent" : "session",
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

function senderPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab || typeof sender.url !== "string") return null;
  try {
    const url = new URL(sender.url);
    return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

function providerFamily(hostname) {
  if (hostname === "chatgpt.com" || hostname === "chat.openai.com") return "openai";
  if (hostname === "claude.ai") return "anthropic";
  return null;
}

function assertExtensionPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    throw new Error("Privacy Shield rejected an untrusted extension message.");
  }
}

function validMapping(mapping) {
  return mapping
    && typeof mapping.scope === "string"
    && mapping.scope.length <= 512
    && typeof mapping.label === "string"
    && typeof mapping.normalized === "string"
    && typeof mapping.value === "string"
    && typeof mapping.placeholder === "string"
    && TOKEN_PATTERN.test(mapping.placeholder);
}

async function settings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return completeSettings(stored[SETTINGS_KEY]);
}

function storageFor(retention) {
  return retention === "persistent" ? chrome.storage.local : chrome.storage.session;
}

async function readVault(area) {
  const stored = await area.get(VAULT_KEY);
  const vault = stored[VAULT_KEY];
  return vault && Array.isArray(vault.mappings)
    ? { mappings: vault.mappings.filter(validMapping).slice(0, MAX_MAPPINGS) }
    : { mappings: [] };
}

async function writeVault(area, vault) {
  if (vault.mappings.length > MAX_MAPPINGS) {
    throw new Error(`Privacy Shield reached its ${MAX_MAPPINGS}-mapping safety limit. Clear local mappings to continue.`);
  }
  await area.set({ [VAULT_KEY]: vault });
}

function conversationId(url, body, tabId) {
  try {
    const payload = JSON.parse(body);
    const keys = ["conversation_id", "conversationId", "chat_conversation_uuid", "chatConversationUuid"];
    for (const key of keys) {
      if (typeof payload[key] === "string" && payload[key]) return `${new URL(url).hostname}:${payload[key].slice(0, 256)}`;
    }
  } catch {
    // Parsing and fail-closed handling happen in the anonymizer.
  }
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/(?:c|chat_conversations)\/([A-Za-z0-9_-]{8,})/);
    if (match) return `${parsed.hostname}:${match[1]}`;
    return `${parsed.hostname}:tab:${tabId ?? "unknown"}`;
  } catch {
    return `unknown:tab:${tabId ?? "unknown"}`;
  }
}

function enqueueVault(task) {
  const result = vaultQueue.then(task, task);
  vaultQueue = result.catch(() => undefined);
  return result;
}

async function sanitizeRequest(message, sender) {
  await storageAccessReady;
  const page = senderPage(sender);
  if (!page) throw new Error("Privacy Shield rejected a request from an unsupported page.");
  let target;
  try {
    target = new URL(message.url, page.href);
  } catch {
    throw new Error("Privacy Shield rejected an invalid target URL.");
  }
  if (target.protocol !== "https:" || providerFamily(target.hostname) !== providerFamily(page.hostname)) {
    throw new Error("Privacy Shield rejected a cross-origin or unsupported target URL.");
  }
  if (String(message.method).toUpperCase() !== "POST") {
    throw new Error("Privacy Shield rejected a non-POST sanitization request.");
  }
  const current = await settings();
  if (!current.enabled) return { ok: true, body: message.body, aliases: [], inspected: 0, disabled: true };
  if (typeof message.body !== "string" || new TextEncoder().encode(message.body).length > MAX_BODY_BYTES) {
    if (current.failClosed) throw new Error("Privacy Shield blocked an unreadable or oversized chat request.");
    return { ok: true, body: message.body, aliases: [], inspected: 0, warning: "uninspected" };
  }

  return enqueueVault(async () => {
    const area = storageFor(current.retention);
    const vault = await readVault(area);
    const scope = conversationId(message.url, message.body, sender.tab?.id);
    const temporaryScope = `${target.hostname}:tab:${sender.tab?.id ?? "unknown"}`;
    let vaultChanged = false;
    if (scope !== temporaryScope) {
      const stableValues = new Set(
        vault.mappings.filter((mapping) => mapping.scope === scope).map((mapping) => mapping.normalized)
      );
      vault.mappings = vault.mappings.filter((mapping) => {
        if (mapping.scope !== temporaryScope) return true;
        vaultChanged = true;
        if (stableValues.has(mapping.normalized)) return false;
        mapping.scope = scope;
        stableValues.add(mapping.normalized);
        return true;
      });
    }
    const aliasFor = async (label, value) => {
      const normalized = normalizeValue(value);
      const existing = vault.mappings.find((mapping) => mapping.scope === scope && mapping.normalized === normalized);
      if (existing) return existing.placeholder;
      const created = {
        scope,
        label,
        normalized,
        value,
        placeholder: placeholder(label),
        createdAt: Date.now()
      };
      vault.mappings.push(created);
      vaultChanged = true;
      return created.placeholder;
    };
    const result = await anonymizeJsonBody(message.body, aliasFor, current);
    if (!result.ok) {
      if (current.failClosed) throw new Error(`Privacy Shield blocked the request. ${result.reason}`);
      return { ok: true, body: message.body, aliases: [], inspected: 0, warning: result.reason };
    }
    if (vaultChanged) await writeVault(area, vault);
    if (sender.tab?.id !== undefined) {
      await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: "#167A68" });
      await chrome.action.setBadgeText({ tabId: sender.tab.id, text: result.aliases.length ? String(result.aliases.length) : "✓" });
      await chrome.action.setTitle({
        tabId: sender.tab.id,
        title: result.aliases.length
          ? `Privacy Shield replaced ${result.aliases.length} sensitive value${result.aliases.length === 1 ? "" : "s"}`
          : "Privacy Shield inspected the last chat request"
      });
    }
    return result;
  });
}

async function allMappings() {
  await storageAccessReady;
  const [sessionVault, localVault] = await Promise.all([
    readVault(chrome.storage.session),
    readVault(chrome.storage.local)
  ]);
  return [...sessionVault.mappings, ...localVault.mappings];
}

async function resolveTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length > MAX_TOKENS_PER_LOOKUP) {
    throw new Error("Privacy Shield rejected an oversized token lookup.");
  }
  const wanted = new Set(tokens.filter((token) => typeof token === "string" && TOKEN_PATTERN.test(token)));
  if (!wanted.size) return {};
  // Read behind the vault write queue so a restore never observes mappings from a
  // sanitize whose storage write has not yet committed (otherwise the response
  // renders raw tokens because the alias is not found yet).
  const mappings = await enqueueVault(() => allMappings());
  return Object.fromEntries(
    mappings
      .filter((mapping) => wanted.has(mapping.placeholder))
      .map((mapping) => [mapping.placeholder, mapping.value])
  );
}

async function status() {
  await storageAccessReady;
  const current = await settings();
  const mappings = await allMappings();
  return { settings: current, mappings: mappings.length };
}

async function saveSettings(next) {
  await storageAccessReady;
  const current = completeSettings(next);
  await chrome.storage.local.set({ [SETTINGS_KEY]: current });
  return current;
}

async function clearMappings() {
  await storageAccessReady;
  await Promise.all([
    chrome.storage.session.remove(VAULT_KEY),
    chrome.storage.local.remove(VAULT_KEY)
  ]);
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  if (!stored[SETTINGS_KEY]) await chrome.storage.local.set({ [SETTINGS_KEY]: completeSettings() });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const run = async () => {
    switch (message?.type) {
      case "SANITIZE_REQUEST":
        return sanitizeRequest(message.payload || {}, sender);
      case "RESOLVE_TOKENS":
        if (!senderPage(sender)) throw new Error("Privacy Shield rejected an untrusted restore request.");
        return { replacements: await resolveTokens(message.tokens || []) };
      case "GET_STATUS":
        assertExtensionPage(sender);
        return status();
      case "SAVE_SETTINGS":
        assertExtensionPage(sender);
        return { settings: await saveSettings(message.settings || {}) };
      case "CLEAR_MAPPINGS":
        assertExtensionPage(sender);
        await clearMappings();
        return { ok: true };
      default:
        throw new Error("Unknown Privacy Shield message.");
    }
  };
  run().then(
    (value) => sendResponse({ ok: true, ...value }),
    (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
  );
  return true;
});
