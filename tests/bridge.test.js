import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const bridgeSource = await readFile(new URL("../src/page-bridge.js", import.meta.url), "utf8");

function createBridgeSandbox(pageHref, onExtensionRequest) {
  const listeners = new Map();
  const fetchCalls = [];
  const xhrCalls = [];

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  class MockFormData {}
  class MockBlob {
    constructor(parts = []) {
      this.parts = parts;
    }
  }

  class MockRequest {
    constructor(input, init = {}) {
      if (input instanceof MockRequest) {
        this.url = input.url;
        this.method = init.method || input.method;
        this.headers = new Headers(init.headers || input.headers);
        this._body = init.body !== undefined ? init.body : input._body;
      } else {
        this.url = String(input);
        this.method = init.method || "GET";
        this.headers = new Headers(init.headers || {});
        this._body = init.body;
      }
    }
    clone() {
      return this;
    }
    async text() {
      return typeof this._body === "string" ? this._body : "";
    }
  }

  class MockXMLHttpRequest {
    constructor() {
      this._headers = {};
      this._events = [];
    }
    open(method, url, async = true) {
      this._open = { method, url, async };
    }
    setRequestHeader(name, value) {
      this._headers[name.toLowerCase()] = value;
    }
    send(body) {
      xhrCalls.push({ ...this._open, headers: { ...this._headers }, body });
    }
    dispatchEvent(event) {
      this._events.push(event);
    }
  }

  const document = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      if (event.type === "privacy-shield:request:v1") {
        queueMicrotask(async () => {
          const reply = await onExtensionRequest(event.detail);
          document.dispatchEvent(new MockCustomEvent("privacy-shield:response:v1", {
            detail: { id: event.detail.id, ...reply }
          }));
        });
      }
      for (const fn of [...(listeners.get(event.type) || [])]) {
        fn(event);
      }
    }
  };

  const nativeFetch = async (input, init) => {
    fetchCalls.push({ input, init });
    return { ok: true, status: 200 };
  };

  const windowObj = {
    fetch: nativeFetch
  };

  const sandbox = {
    window: windowObj,
    document,
    location: new URL(pageHref),
    URL,
    URLSearchParams,
    Headers,
    Request: MockRequest,
    FormData: MockFormData,
    Blob: MockBlob,
    CustomEvent: MockCustomEvent,
    XMLHttpRequest: MockXMLHttpRequest,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    console: { error() {} }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bridgeSource, sandbox);

  return { sandbox, fetchCalls, xhrCalls, MockFormData, MockBlob, MockRequest, MockXMLHttpRequest };
}

test("intercepts ChatGPT, Claude, Gemini, and Le Chat JSON POSTs and skips third-party origins", async () => {
  const providers = [
    { page: "https://chatgpt.com/c/1", target: "https://chatgpt.com/backend-api/conversation" },
    { page: "https://claude.ai/chat/1", target: "https://claude.ai/api/organizations/org/chat_conversations/1/completion" },
    { page: "https://gemini.google.com/app/1", target: "https://gemini.google.com/api/chat" },
    { page: "https://chat.mistral.ai/chat/1", target: "https://chat.mistral.ai/api/chat" }
  ];

  for (const { page, target } of providers) {
    const seen = [];
    const { sandbox, fetchCalls } = createBridgeSandbox(page, async (detail) => {
      seen.push(detail);
      return { ok: true, body: JSON.stringify({ sanitized: true }) };
    });

    await sandbox.window.fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "alice@example.com" })
    });
    assert.equal(seen.length, 1, `expected interception on ${target}`);
    assert.equal(seen[0].bodyKind, "json");
    assert.equal(fetchCalls[0].init.body, JSON.stringify({ sanitized: true }));

    // Third-party POST is untouched
    await sandbox.window.fetch("https://thirdparty.example.org/collect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ping: true })
    });
    assert.equal(seen.length, 1);
    assert.equal(fetchCalls.length, 2);
  }
});

test("intercepts Gemini form-urlencoded f.req payloads over fetch (string & URLSearchParams) and XHR", async () => {
  const seen = [];
  const { sandbox, fetchCalls, xhrCalls, MockXMLHttpRequest } = createBridgeSandbox(
    "https://gemini.google.com/app/conv1234",
    async (detail) => {
      seen.push(detail);
      return { ok: true, body: "f.req=%5Bnull%2C%22sanitized%22%5D&at=OK" };
    }
  );

  const endpoint = "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";

  // 1. fetch with URLSearchParams
  await sandbox.window.fetch(endpoint, {
    method: "POST",
    body: new URLSearchParams({ "f.req": "[null,\"secret\"]", at: "OK" })
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].bodyKind, "form");
  assert.equal(seen[0].knownChatRequest, true);
  assert.equal(fetchCalls[0].init.body, "f.req=%5Bnull%2C%22sanitized%22%5D&at=OK");

  // 2. XMLHttpRequest with setRequestHeader
  const xhr = new MockXMLHttpRequest();
  xhr.open("POST", endpoint, true);
  xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
  xhr.send("f.req=%5Bnull%2C%22secret%22%5D&at=OK");

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(seen.length, 2);
  assert.equal(seen[1].bodyKind, "form");
  assert.equal(xhrCalls.length, 1);
  assert.equal(xhrCalls[0].body, "f.req=%5Bnull%2C%22sanitized%22%5D&at=OK");
});

test("detects FormData and Blob uploads on provider upload endpoints (blocks fail-closed, passes through fail-open)", async () => {
  const seenBlocked = [];
  const blockedEnv = createBridgeSandbox("https://chatgpt.com/c/123", async (detail) => {
    seenBlocked.push(detail);
    return { ok: false, error: "Privacy Shield blocked an unscanned file upload." };
  });

  const formData = new blockedEnv.MockFormData();
  await assert.rejects(
    blockedEnv.sandbox.window.fetch("https://chatgpt.com/backend-api/files", {
      method: "POST",
      body: formData
    }),
    /file upload/i
  );
  assert.equal(seenBlocked.length, 1);
  assert.equal(seenBlocked[0].bodyKind, "upload");
  assert.equal(seenBlocked[0].uploadRequest, true);
  assert.equal(blockedEnv.fetchCalls.length, 0);

  // Fail-open (passThrough: true) sends original Blob untouched
  const seenWarn = [];
  const warnEnv = createBridgeSandbox("https://chat.mistral.ai/chat/123", async (detail) => {
    seenWarn.push(detail);
    return { ok: true, passThrough: true, body: null };
  });
  const blob = new warnEnv.MockBlob(["file-bytes"]);
  await warnEnv.sandbox.window.fetch("https://chat.mistral.ai/api/files", {
    method: "POST",
    body: blob
  });
  assert.equal(seenWarn.length, 1);
  assert.equal(seenWarn[0].bodyKind, "upload");
  assert.equal(warnEnv.fetchCalls.length, 1);
  assert.equal(warnEnv.fetchCalls[0].init.body, blob);
});

test("blocks synchronous XHR requests to provider hosts", () => {
  const { MockXMLHttpRequest } = createBridgeSandbox("https://claude.ai/chat/1", async () => ({ ok: true, body: "{}" }));
  const xhr = new MockXMLHttpRequest();
  xhr.open("POST", "https://claude.ai/api/append_message", false);
  assert.throws(() => xhr.send("{}"), /synchronous/i);
});

test("Le Chat tRPC calls count as chat requests, so unreadable bodies are not skipped", async () => {
  const seen = [];
  const env = createBridgeSandbox("https://chat.mistral.ai/chat", async (detail) => {
    seen.push(detail);
    return { ok: false, error: "blocked" };
  });
  await assert.rejects(env.sandbox.window.fetch("https://chat.mistral.ai/api/trpc/message.newChat", {
    method: "POST",
    body: new env.MockBlob(["{}"])
  }), /blocked/);
  assert.equal(seen[0].bodyKind, "unreadable");
  assert.equal(env.fetchCalls.length, 0);
});

test("uploads that go around the chat hosts are still announced", async () => {
  const seen = [];
  const answer = async (detail) => { seen.push(detail); return { ok: false, error: "blocked" }; };
  const chatgpt = createBridgeSandbox("https://chatgpt.com/", answer);
  await assert.rejects(chatgpt.sandbox.window.fetch("https://chatgpt.com/backend-api/files", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_name: "a.pdf" })
  }), /blocked/);
  const gemini = createBridgeSandbox("https://gemini.google.com/app", answer);
  await assert.rejects(gemini.sandbox.window.fetch("https://content-push.googleapis.com/upload", {
    method: "POST",
    body: "File name: a.pdf"
  }), /blocked/);
  assert.deepEqual(seen.map((detail) => detail.bodyKind), ["upload-start", "upload"]);
  // The same host is none of our business on the other providers.
  await chatgpt.sandbox.window.fetch("https://content-push.googleapis.com/upload", { method: "POST", body: "x" });
  assert.equal(seen.length, 2);
});
