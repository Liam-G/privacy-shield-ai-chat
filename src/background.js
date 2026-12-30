import {
  ALLOWED_HOSTS,
  MAX_TOKENS_PER_LOOKUP,
  SETTINGS_KEY,
  VAULT_KEY,
  IndexedVault,
  completeSettings,
  providerFamily,
  sanitizePayload,
  vaultOptionsFor
} from "./vault.js";

let vaultQueue = Promise.resolve();
const vaultCache = new Map();

const storageAccessReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
  chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
]);

function senderPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.tab || typeof sender.url !== "string") return null;
  try {
    const url = new URL(sender.url);
    return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

function assertExtensionPage(sender) {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    throw new Error("Privacy Shield rejected an untrusted extension message.");
  }
}

async function settings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return completeSettings(stored[SETTINGS_KEY]);
}

function areaNameFor(retention) {
  return retention === "persistent" ? "local" : "session";
}

function storageArea(name) {
  return name === "local" ? chrome.storage.local : chrome.storage.session;
}

async function getVault(areaName, current) {
  const options = vaultOptionsFor(areaName, current);
  const { maxEntries } = options;
  const cached = vaultCache.get(areaName);
  if (cached) {
    if (maxEntries && cached.maxEntries !== maxEntries) {
      cached.maxEntries = maxEntries;
      if (cached.enforceCapacity() > 0) await saveVault(areaName, cached);
    }
    return cached;
  }
  const area = storageArea(areaName);
  const stored = await area.get(VAULT_KEY);
  const raw = stored[VAULT_KEY];
  const vault = new IndexedVault(raw?.mappings || [], options);
  vaultCache.set(areaName, vault);
  return vault;
}

async function saveVault(areaName, vault) {
  const area = storageArea(areaName);
  await area.set({ [VAULT_KEY]: vault.serialize() });
}

function enqueueVault(task) {
  const result = vaultQueue.then(task, task);
  vaultQueue = result.catch(() => undefined);
  return result;
}

async function setBadge(tabId, { color, text, title }) {
  if (tabId === undefined) return;
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color }),
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setTitle({ tabId, title })
  ]);
}

async function sanitizeRequest(message, sender) {
  await storageAccessReady;
  const page = senderPage(sender);
  if (!page) throw new Error("Privacy Shield rejected a request from an unsupported page.");
  const current = await settings();
  const areaName = areaNameFor(current.retention);

  return enqueueVault(async () => {
    const vault = await getVault(areaName, current);
    let result;
    try {
      result = await sanitizePayload({
        url: message.url,
        pageUrl: page.href,
        method: message.method,
        body: message.body,
        contentType: message.contentType || "",
        bodyKind: message.bodyKind || "json",
        uploadRequest: Boolean(message.uploadRequest),
        tabId: sender.tab?.id,
        settings: current,
        vault
      });
    } catch (error) {
      if (error?.code === "UPLOAD_BLOCKED") {
        await setBadge(sender.tab?.id, {
          color: "#B83D36",
          text: "!",
          title: "Privacy Shield blocked a file upload it cannot scan"
        });
      }
      throw error;
    }

    if (result.vaultChanged) await saveVault(areaName, vault);

    if (result.warning === "upload_not_scanned") {
      await setBadge(sender.tab?.id, {
        color: "#C97A16",
        text: "!",
        title: "Privacy Shield: File upload was not scanned"
      });
    } else if (!result.disabled) {
      await setBadge(sender.tab?.id, {
        color: "#167A68",
        text: result.aliases.length ? String(result.aliases.length) : "✓",
        title: result.aliases.length
          ? `Privacy Shield replaced ${result.aliases.length} sensitive value${result.aliases.length === 1 ? "" : "s"}`
          : "Privacy Shield inspected the last chat request"
      });
    }
    return result;
  });
}

async function resolveTokens(tokens, family) {
  if (!Array.isArray(tokens) || tokens.length > MAX_TOKENS_PER_LOOKUP) {
    throw new Error("Privacy Shield rejected an oversized token lookup.");
  }
  await storageAccessReady;
  const current = await settings();
  // Read behind the vault write queue so a restore never observes mappings from a
  // sanitize whose storage write has not yet committed.
  return enqueueVault(async () => {
    const [sessionVault, localVault] = await Promise.all([
      getVault("session", current),
      getVault("local", current)
    ]);
    const sessionRes = sessionVault.resolveTokens(tokens, undefined, family);
    const localRes = localVault.resolveTokens(tokens, undefined, family);
    const writes = [];
    if (sessionRes.touched) writes.push(saveVault("session", sessionVault));
    if (localRes.touched) writes.push(saveVault("local", localVault));
    if (writes.length) await Promise.all(writes);
    return { ...localRes.replacements, ...sessionRes.replacements };
  });
}

async function status() {
  await storageAccessReady;
  const current = await settings();
  return enqueueVault(async () => {
    const [sessionVault, localVault] = await Promise.all([
      getVault("session", current),
      getVault("local", current)
    ]);
    const sessionStats = sessionVault.stats();
    const localStats = localVault.stats();
    const mergedScopes = new Map();
    for (const item of [...sessionStats.scopes, ...localStats.scopes]) {
      const prev = mergedScopes.get(item.scope);
      if (prev) {
        prev.count += item.count;
        prev.lastUsedAt = Math.max(prev.lastUsedAt, item.lastUsedAt);
      } else {
        mergedScopes.set(item.scope, { ...item });
      }
    }
    const scopes = [...mergedScopes.values()].sort(
      (left, right) => right.lastUsedAt - left.lastUsedAt || left.scope.localeCompare(right.scope)
    );
    const total = sessionStats.total + localStats.total;
    return {
      settings: current,
      mappings: total,
      vault: {
        total,
        maxEntries: current.maxVaultEntries,
        sessionCount: sessionStats.total,
        localCount: localStats.total,
        scopes
      }
    };
  });
}

async function saveSettings(next) {
  await storageAccessReady;
  const current = completeSettings(next);
  await chrome.storage.local.set({ [SETTINGS_KEY]: current });
  await enqueueVault(async () => {
    for (const areaName of ["session", "local"]) {
      const cached = vaultCache.get(areaName);
      if (cached) {
        cached.maxEntries = current.maxVaultEntries;
        if (cached.enforceCapacity() > 0) await saveVault(areaName, cached);
      }
    }
  });
  return current;
}

async function clearMappings(scope) {
  await storageAccessReady;
  return enqueueVault(async () => {
    const current = await settings();
    if (typeof scope === "string" && scope.trim()) {
      const [sessionVault, localVault] = await Promise.all([
        getVault("session", current),
        getVault("local", current)
      ]);
      const removedSession = sessionVault.clearScope(scope);
      const removedLocal = localVault.clearScope(scope);
      const writes = [];
      if (removedSession > 0) writes.push(saveVault("session", sessionVault));
      if (removedLocal > 0) writes.push(saveVault("local", localVault));
      if (writes.length) await Promise.all(writes);
      return { removed: removedSession + removedLocal, scope };
    }
    vaultCache.set("session", new IndexedVault([], vaultOptionsFor("session", current)));
    vaultCache.set("local", new IndexedVault([], vaultOptionsFor("local", current)));
    await Promise.all([
      chrome.storage.session.remove(VAULT_KEY),
      chrome.storage.local.remove(VAULT_KEY)
    ]);
    return { clearedAll: true };
  });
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
        {
          const page = senderPage(sender);
          if (!page) throw new Error("Privacy Shield rejected an untrusted restore request.");
          return { replacements: await resolveTokens(message.tokens || [], providerFamily(page.hostname)) };
        }
      case "GET_STATUS":
        assertExtensionPage(sender);
        return status();
      case "SAVE_SETTINGS":
        assertExtensionPage(sender);
        return { settings: await saveSettings(message.settings || {}) };
      case "CLEAR_MAPPINGS":
        assertExtensionPage(sender);
        return clearMappings(message.scope);
      default:
        throw new Error("Unknown Privacy Shield message.");
    }
  };
  run().then(
    (value) => sendResponse({ ok: true, ...value }),
    (error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      code: error?.code
    })
  );
  return true;
});
