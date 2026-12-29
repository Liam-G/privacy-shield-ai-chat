(() => {
  "use strict";

  const REQUEST_EVENT = "privacy-shield:request:v1";
  const RESPONSE_EVENT = "privacy-shield:response:v1";
  const TOKEN_PATTERN = /⟦PSH_[A-Z0-9_]+_[A-Za-z0-9_-]{16}⟧/g;
  const RESTORE_DEBOUNCE_MS = 35;
  const MAX_TOKEN_CACHE = 4000;
  const IGNORED_SELECTOR = "script, style, noscript, textarea, input, select, option, [contenteditable='true'], [contenteditable=''], [role='textbox'], [data-privacy-shield-ignore]";

  const pendingNodes = new Set();
  const restoredNodes = new WeakMap();
  const applyingNodes = new WeakSet();
  const tokenCache = new Map();
  let restoreTimer;
  let badge;

  function send(message) {
    return chrome.runtime.sendMessage(message).then((response) => {
      if (!response?.ok) {
        const error = new Error(response?.error || "Privacy Shield is unavailable.");
        if (response?.code) error.code = response.code;
        throw error;
      }
      return response;
    });
  }

  function rememberToken(token, cleartext) {
    if (tokenCache.has(token)) tokenCache.delete(token);
    tokenCache.set(token, cleartext);
    while (tokenCache.size > MAX_TOKEN_CACHE) {
      const oldest = tokenCache.keys().next().value;
      tokenCache.delete(oldest);
    }
  }

  function replaceKnownTokens(text, lookup) {
    if (typeof text !== "string" || !text.includes("⟦PSH_")) return text;
    return text.replace(TOKEN_PATTERN, (token) => {
      if (lookup instanceof Map) {
        return lookup.has(token) ? lookup.get(token) : token;
      }
      return Object.prototype.hasOwnProperty.call(lookup, token) ? lookup[token] : token;
    });
  }

  document.addEventListener(REQUEST_EVENT, async (event) => {
    const detail = event.detail;
    const validBody = typeof detail?.body === "string"
      || detail?.bodyKind === "upload"
      || detail?.bodyKind === "unreadable";
    if (!detail || typeof detail.id !== "string" || !validBody) return;
    try {
      const response = await send({ type: "SANITIZE_REQUEST", payload: detail });
      document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {
        detail: {
          id: detail.id,
          ok: true,
          body: response.body,
          passThrough: Boolean(response.passThrough)
        }
      }));
      if (response.disabled) {
        showStatus("Paused", "normal");
      } else if (response.warning === "upload_not_scanned") {
        showStatus(
          "File upload not scanned",
          "warning",
          "Privacy Shield cannot scan file or binary uploads. Enable Fail closed in the popup to block unscanned uploads."
        );
      } else if (response.warning) {
        showStatus("Unscanned", "warning", String(response.warning));
      } else if (response.aliases?.length) {
        showStatus(`${response.aliases.length} protected`, "normal");
      } else {
        showStatus("Checked", "normal");
      }
    } catch (error) {
      document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {
        detail: { id: detail.id, ok: false, error: error.message }
      }));
      const isUploadBlocked = error.code === "UPLOAD_BLOCKED" || /file upload/i.test(error.message);
      showStatus(isUploadBlocked ? "Upload blocked" : "Blocked", "danger", error.message);
    }
  }, true);

  function eligibleTextNode(node) {
    if (!node || node.nodeType !== Node.TEXT_NODE) return false;
    if (applyingNodes.has(node)) return false;
    const parent = node.parentElement;
    if (!parent || typeof node.nodeValue !== "string" || !node.nodeValue.includes("⟦PSH_")) return false;
    const previous = restoredNodes.get(node);
    if (previous && previous.restoredText === node.nodeValue) return false;
    return !parent.closest(IGNORED_SELECTOR);
  }

  function collect(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      if (eligibleTextNode(root)) pendingNodes.add(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (eligibleTextNode(walker.currentNode)) pendingNodes.add(walker.currentNode);
    }
  }

  function scheduleRestore(root) {
    collect(root);
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(restorePending, RESTORE_DEBOUNCE_MS);
  }

  function applyPrivateText(node, value) {
    if (!node || !node.isConnected || node.nodeType !== Node.TEXT_NODE) return;
    if (node.nodeValue === value) return;
    applyingNodes.add(node);
    try {
      // Update Text.nodeValue in place so React Fiber references and parent
      // childLists stay intact during streaming and reconciliation.
      node.nodeValue = value;
      restoredNodes.set(node, { restoredText: value });
      const parent = node.parentElement;
      if (parent && typeof parent.setAttribute === "function" && !parent.hasAttribute("data-privacy-shield-restored")) {
        parent.setAttribute("data-privacy-shield-restored", "true");
      }
    } catch {
      // Defensive guard: ignore detached or immutable nodes mid-reconciliation.
    } finally {
      applyingNodes.delete(node);
    }
  }

  async function restorePending() {
    const nodes = [...pendingNodes].filter((node) => node.isConnected && eligibleTextNode(node));
    pendingNodes.clear();
    if (!nodes.length) return;

    const tokens = [...new Set(nodes.flatMap((node) => node.nodeValue.match(TOKEN_PATTERN) || []))];
    if (!tokens.length) return;

    const missingTokens = tokens.filter((token) => !tokenCache.has(token));
    try {
      if (missingTokens.length) {
        const { replacements } = await send({ type: "RESOLVE_TOKENS", tokens: missingTokens });
        if (replacements && typeof replacements === "object") {
          for (const [token, cleartext] of Object.entries(replacements)) {
            rememberToken(token, cleartext);
          }
        }
      }
      for (const node of nodes) {
        if (!node.isConnected || !eligibleTextNode(node)) continue;
        const currentText = node.nodeValue;
        const nextText = replaceKnownTokens(currentText, tokenCache);
        if (nextText !== currentText) {
          applyPrivateText(node, nextText);
        }
      }
    } catch (error) {
      showStatus("Restore failed", "danger", error.message);
    }
  }

  function handleCopy(event) {
    if (!event?.clipboardData || typeof window === "undefined" || typeof window.getSelection !== "function") return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const selectedText = selection.toString();
    if (!selectedText || !selectedText.includes("⟦PSH_")) return;
    const restored = replaceKnownTokens(selectedText, tokenCache);
    if (restored !== selectedText) {
      event.preventDefault();
      event.clipboardData.setData("text/plain", restored);
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "characterData") {
        if (!applyingNodes.has(mutation.target)) scheduleRestore(mutation.target);
      } else if (mutation.addedNodes) {
        for (const node of mutation.addedNodes) scheduleRestore(node);
      }
    }
  });

  function showStatus(text, tone = "normal", title = "") {
    if (!document.documentElement) return;
    const resolvedTone = tone === true ? "danger" : tone === false ? "normal" : tone;
    if (!badge) {
      badge = document.createElement("div");
      badge.id = "privacy-shield-indicator";
      badge.dataset.privacyShieldIgnore = "true";
      const dot = document.createElement("span");
      dot.className = "privacy-shield-dot";
      const label = document.createElement("span");
      label.className = "privacy-shield-label";
      badge.append(dot, label);
      document.documentElement.appendChild(badge);
    }
    badge.classList.toggle("privacy-shield-danger", resolvedTone === "danger");
    badge.classList.toggle("privacy-shield-warning", resolvedTone === "warning");
    badge.querySelector(".privacy-shield-label").textContent = text;
    badge.title = title || "Privacy Shield runs locally before supported chat requests leave this page.";
    badge.classList.add("privacy-shield-visible");
    clearTimeout(showStatus.timer);
    const durationMs = resolvedTone === "warning" || resolvedTone === "danger" ? 5500 : 3500;
    showStatus.timer = setTimeout(() => badge?.classList.remove("privacy-shield-visible"), durationMs);
  }

  function start() {
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    document.addEventListener("copy", handleCopy, true);
    scheduleRestore(document.documentElement);
    showStatus("Protection active");
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
