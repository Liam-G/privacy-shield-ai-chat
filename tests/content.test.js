import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const contentSource = await readFile(new URL("../src/content.js", import.meta.url), "utf8");

function createDomSandbox(onRuntimeMessage) {
  const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_NODE: 9 };
  const NodeFilter = { SHOW_TEXT: 4 };
  const listeners = new Map();
  let observerCallback = null;
  let currentSelection = { isCollapsed: true, toString: () => "" };

  class MockClassList {
    constructor() {
      this._set = new Set();
    }
    add(name) {
      this._set.add(name);
    }
    remove(name) {
      this._set.delete(name);
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) this._set.delete(name);
        else this._set.add(name);
      } else if (force) {
        this._set.add(name);
      } else {
        this._set.delete(name);
      }
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentElement = null;
      this.childNodes = [];
      this.isConnected = false;
    }
  }

  class MockText extends MockNode {
    constructor(value) {
      super(Node.TEXT_NODE);
      this.nodeValue = value;
    }
  }

  class MockElement extends MockNode {
    constructor(tagName) {
      super(Node.ELEMENT_NODE);
      this.tagName = tagName.toUpperCase();
      this.attributes = new Map();
      this.dataset = new Proxy({}, {
        set: (target, prop, val) => {
          target[prop] = val;
          const attr = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          this.attributes.set(attr, String(val));
          return true;
        },
        get: (target, prop) => target[prop]
      });
      this.classList = new MockClassList();
      this.className = "";
      this.id = "";
      this.title = "";
      this._textContent = "";
    }
    get textContent() {
      if (this.childNodes.length) {
        return this.childNodes.map((c) => (c.nodeType === Node.TEXT_NODE ? c.nodeValue : c.textContent)).join("");
      }
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = String(val);
      this.childNodes = [];
    }
    appendChild(child) {
      child.parentElement = this;
      this._setConnected(child, this.isConnected);
      this.childNodes.push(child);
      return child;
    }
    append(...children) {
      for (const child of children) this.appendChild(child);
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx === -1) throw new Error("NotFoundError: The node to be removed is not a child of this node.");
      this.childNodes.splice(idx, 1);
      child.parentElement = null;
      this._setConnected(child, false);
      return child;
    }
    _setConnected(node, connected) {
      node.isConnected = connected;
      for (const child of node.childNodes || []) this._setConnected(child, connected);
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    matches(selectorList) {
      const selectors = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
      for (const sel of selectors) {
        if (sel === "[data-privacy-shield-ignore]" && this.hasAttribute("data-privacy-shield-ignore")) return true;
        if (sel === "[contenteditable='true']" && this.getAttribute("contenteditable") === "true") return true;
        if (sel === "[contenteditable='']" && this.getAttribute("contenteditable") === "") return true;
        if (sel === "[role='textbox']" && this.getAttribute("role") === "textbox") return true;
        if (/^[a-z]+$/i.test(sel) && this.tagName === sel.toUpperCase()) return true;
      }
      return false;
    }
    closest(selectorList) {
      let cur = this;
      while (cur) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel) {
      for (const child of this.childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          if (sel.startsWith(".") && child.className === sel.slice(1)) return child;
          const nested = child.querySelector(sel);
          if (nested) return nested;
        }
      }
      return null;
    }
  }

  const documentElement = new MockElement("html");
  documentElement.isConnected = true;

  class MockMutationObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
  }

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const document = {
    nodeType: Node.DOCUMENT_NODE,
    documentElement,
    createElement(tag) {
      return new MockElement(tag);
    },
    createTextNode(text) {
      return new MockText(text);
    },
    createTreeWalker(root) {
      const list = [];
      function walk(node) {
        if (node.nodeType === Node.TEXT_NODE) list.push(node);
        for (const child of node.childNodes || []) walk(child);
      }
      walk(root);
      let index = -1;
      return {
        get currentNode() {
          return list[index];
        },
        nextNode() {
          index += 1;
          return index < list.length;
        }
      };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    }
  };

  const sandbox = {
    Node,
    NodeFilter,
    document,
    window: {
      getSelection: () => currentSelection
    },
    MutationObserver: MockMutationObserver,
    CustomEvent: MockCustomEvent,
    chrome: {
      runtime: {
        sendMessage: (msg) => Promise.resolve(onRuntimeMessage(msg))
      }
    },
    setTimeout: (fn, ms, ...args) => {
      const timer = setTimeout(fn, ms, ...args);
      timer.unref?.();
      return timer;
    },
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(contentSource, sandbox);

  return {
    document,
    documentElement,
    triggerMutations(mutations) {
      observerCallback(mutations);
    },
    setSelection(text) {
      currentSelection = {
        isCollapsed: !text,
        toString: () => text
      };
    },
    MockCustomEvent
  };
}

test("restores aliases in place without breaking React Text-node identity or removeChild", async () => {
  const token = "⟦PSH_EMAIL_AAAAAAAAAAAAAAAA⟧";
  let resolveCalls = 0;
  const env = createDomSandbox(async (msg) => {
    if (msg.type === "RESOLVE_TOKENS") {
      resolveCalls += 1;
      return { ok: true, replacements: { [token]: "alice@example.com" } };
    }
    return { ok: true };
  });

  const paragraph = env.document.createElement("p");
  const textNode = env.document.createTextNode(`Hello ${token}!`);
  paragraph.appendChild(textNode);
  env.documentElement.appendChild(paragraph);

  env.triggerMutations([{ type: "childList", addedNodes: [paragraph] }]);
  await new Promise((resolve) => setTimeout(resolve, 70));

  // Text node was updated in place; parent still holds the exact same Text node reference.
  assert.equal(resolveCalls, 1);
  assert.equal(paragraph.childNodes.length, 1);
  assert.equal(paragraph.childNodes[0], textNode);
  assert.equal(textNode.nodeValue, "Hello alice@example.com!");
  assert.equal(paragraph.getAttribute("data-privacy-shield-restored"), "true");

  // React reconciliation removeChild succeeds without throwing NotFoundError.
  assert.doesNotThrow(() => paragraph.removeChild(textNode));
});

test("handles streaming partial tokens and React re-renders cleanly from cache", async () => {
  const token = "⟦PSH_PERSON_BBBBBBBBBBBBBBBB⟧";
  let resolveCalls = 0;
  const env = createDomSandbox(async (msg) => {
    if (msg.type === "RESOLVE_TOKENS") {
      resolveCalls += 1;
      return { ok: true, replacements: { [token]: "Dr. Maria Rossi" } };
    }
    return { ok: true };
  });

  const span = env.document.createElement("span");
  const textNode = env.document.createTextNode("Dear ⟦PSH_PERSON_BBBB");
  span.appendChild(textNode);
  env.documentElement.appendChild(span);

  // Incomplete token mid-stream must remain untouched and not trigger IPC
  env.triggerMutations([{ type: "characterData", target: textNode }]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(resolveCalls, 0);
  assert.equal(textNode.nodeValue, "Dear ⟦PSH_PERSON_BBBB");

  // Next streaming chunk completes the token
  textNode.nodeValue = `Dear ${token}, welcome`;
  env.triggerMutations([{ type: "characterData", target: textNode }]);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(resolveCalls, 1);
  assert.equal(textNode.nodeValue, "Dear Dr. Maria Rossi, welcome");

  // React re-renders node with next chunk re-introducing the raw token -> restored from cache with 0 extra IPC!
  textNode.nodeValue = `Dear ${token}, welcome to Zurich.`;
  env.triggerMutations([{ type: "characterData", target: textNode }]);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(resolveCalls, 1);
  assert.equal(textNode.nodeValue, "Dear Dr. Maria Rossi, welcome to Zurich.");
});

test("skips editable composer inputs and handles copy events cleanly", async () => {
  const token = "⟦PSH_EMAIL_CCCCCCCCCCCCCCCC⟧";
  const env = createDomSandbox(async (msg) => {
    if (msg.type === "RESOLVE_TOKENS") {
      return { ok: true, replacements: { [token]: "secret@example.ch" } };
    }
    return { ok: true };
  });

  // Editable composer must NOT be mutated
  const composer = env.document.createElement("div");
  composer.setAttribute("contenteditable", "true");
  const composerText = env.document.createTextNode(`Draft ${token}`);
  composer.appendChild(composerText);
  env.documentElement.appendChild(composer);

  // Regular assistant message restores and warms tokenCache
  const msgEl = env.document.createElement("p");
  const msgText = env.document.createTextNode(`Reply ${token}`);
  msgEl.appendChild(msgText);
  env.documentElement.appendChild(msgEl);

  env.triggerMutations([{ type: "childList", addedNodes: [composer, msgEl] }]);
  await new Promise((resolve) => setTimeout(resolve, 70));

  assert.equal(composerText.nodeValue, `Draft ${token}`);
  assert.equal(msgText.nodeValue, "Reply secret@example.ch");

  // Copy event containing raw token (e.g. mid-re-render) writes restored cleartext to clipboard
  env.setSelection(`Contact ${token} now`);
  let prevented = false;
  const clipboard = {};
  env.document.dispatchEvent({
    type: "copy",
    preventDefault() {
      prevented = true;
    },
    clipboardData: {
      setData(type, data) {
        clipboard[type] = data;
      }
    }
  });
  assert.equal(prevented, true);
  assert.equal(clipboard["text/plain"], "Contact secret@example.ch now");

  // Copy event with already-clean text does not interfere with native copy
  env.setSelection("Reply secret@example.ch");
  prevented = false;
  env.document.dispatchEvent({
    type: "copy",
    preventDefault() {
      prevented = true;
    },
    clipboardData: { setData() {} }
  });
  assert.equal(prevented, false);
});

test("displays clear warning and danger badges for unscanned and blocked file uploads", async () => {
  let mode = "warn";
  const env = createDomSandbox(async (msg) => {
    if (msg.type === "SANITIZE_REQUEST") {
      if (mode === "warn") {
        return { ok: true, passThrough: true, body: null, warning: "upload_not_scanned" };
      }
      return {
        ok: false,
        code: "UPLOAD_BLOCKED",
        error: "Privacy Shield blocked an unscanned file upload."
      };
    }
    return { ok: true };
  });

  // 1. Fail-closed off -> warning badge "File upload not scanned"
  env.document.dispatchEvent(new env.MockCustomEvent("privacy-shield:request:v1", {
    detail: { id: "req-1", url: "https://chatgpt.com/backend-api/files", method: "POST", body: null, bodyKind: "upload", uploadRequest: true }
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  const badge = env.documentElement.childNodes.find((n) => n.id === "privacy-shield-indicator");
  assert.ok(badge, "status badge should exist");
  assert.equal(badge.querySelector(".privacy-shield-label").textContent, "File upload not scanned");
  assert.equal(badge.classList.contains("privacy-shield-warning"), true);
  assert.equal(badge.classList.contains("privacy-shield-danger"), false);

  // 2. Fail-closed on -> danger badge "Upload blocked"
  mode = "block";
  env.document.dispatchEvent(new env.MockCustomEvent("privacy-shield:request:v1", {
    detail: { id: "req-2", url: "https://chatgpt.com/backend-api/files", method: "POST", body: null, bodyKind: "upload", uploadRequest: true }
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(badge.querySelector(".privacy-shield-label").textContent, "Upload blocked");
  assert.equal(badge.classList.contains("privacy-shield-danger"), true);
  assert.equal(badge.classList.contains("privacy-shield-warning"), false);
});
