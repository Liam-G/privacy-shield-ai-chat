(() => {
  "use strict";

  const REQUEST_EVENT = "privacy-shield:request:v1";
  const RESPONSE_EVENT = "privacy-shield:response:v1";
  const TOKEN_PATTERN = /⟦PSH_[A-Z0-9_]+_[A-Za-z0-9_-]{16}⟧/g;
  const pendingNodes = new Set();
  let restoreTimer;
  let badge;

  function send(message) {
    return chrome.runtime.sendMessage(message).then((response) => {
      if (!response?.ok) throw new Error(response?.error || "Privacy Shield is unavailable.");
      return response;
    });
  }

  document.addEventListener(REQUEST_EVENT, async (event) => {
    const detail = event.detail;
    if (!detail || typeof detail.id !== "string" || typeof detail.body !== "string") return;
    try {
      const response = await send({ type: "SANITIZE_REQUEST", payload: detail });
      document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {
        detail: { id: detail.id, ok: true, body: response.body }
      }));
      showStatus(response.disabled ? "Paused" : response.aliases?.length ? `${response.aliases.length} protected` : "Checked", false);
    } catch (error) {
      document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {
        detail: { id: detail.id, ok: false, error: error.message }
      }));
      showStatus("Blocked", true, error.message);
    }
  }, true);

  function eligibleTextNode(node) {
    const parent = node.parentElement;
    if (!parent || !node.nodeValue?.includes("⟦PSH_")) return false;
    return !parent.closest("script, style, textarea, input, [contenteditable='true'], [data-privacy-shield-ignore]");
  }

  function collect(root) {
    if (root.nodeType === Node.TEXT_NODE) {
      if (eligibleTextNode(root)) pendingNodes.add(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (eligibleTextNode(walker.currentNode)) pendingNodes.add(walker.currentNode);
  }

  function scheduleRestore(root) {
    collect(root);
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(restorePending, 35);
  }

  async function restorePending() {
    const nodes = [...pendingNodes].filter((node) => node.isConnected && eligibleTextNode(node));
    pendingNodes.clear();
    const tokens = [...new Set(nodes.flatMap((node) => node.nodeValue.match(TOKEN_PATTERN) || []))];
    if (!tokens.length) return;
    try {
      const { replacements } = await send({ type: "RESOLVE_TOKENS", tokens });
      for (const node of nodes) {
        let value = node.nodeValue;
        for (const [token, cleartext] of Object.entries(replacements)) value = value.replaceAll(token, cleartext);
        if (value !== node.nodeValue) renderPrivateText(node, value);
      }
    } catch (error) {
      showStatus("Restore failed", true, error.message);
    }
  }

  function renderPrivateText(node, value) {
    const host = document.createElement("privacy-shield-text");
    host.dataset.privacyShieldIgnore = "true";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = ":host { display: inline !important; color: inherit; font: inherit; white-space: inherit; }";
    shadow.append(style, document.createTextNode(value));
    node.replaceWith(host);
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "characterData") scheduleRestore(mutation.target);
      for (const node of mutation.addedNodes) scheduleRestore(node);
    }
  });

  function showStatus(text, danger = false, title = "") {
    if (!document.documentElement) return;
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
    badge.classList.toggle("privacy-shield-danger", danger);
    badge.querySelector(".privacy-shield-label").textContent = text;
    badge.title = title || "Privacy Shield runs locally before supported chat requests leave this page.";
    badge.classList.add("privacy-shield-visible");
    clearTimeout(showStatus.timer);
    showStatus.timer = setTimeout(() => badge?.classList.remove("privacy-shield-visible"), 3500);
  }

  function start() {
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    scheduleRestore(document.documentElement);
    showStatus("Protection active");
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
