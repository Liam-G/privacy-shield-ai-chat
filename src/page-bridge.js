(() => {
  "use strict";

  const REQUEST_EVENT = "privacy-shield:request:v1";
  const RESPONSE_EVENT = "privacy-shield:response:v1";
  const PATCHED = Symbol.for("privacy-shield.network-patched");
  const TIMEOUT_MS = 10_000;

  function providerUrl(rawUrl, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return false;
    let url;
    try {
      url = new URL(rawUrl, location.href);
    } catch {
      return null;
    }
    return ["chatgpt.com", "chat.openai.com", "claude.ai"].includes(url.hostname) ? url : null;
  }

  function isKnownChatRequest(url) {
    if (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") {
      return /\/backend-(?:api|alt|anon)\/(?:f\/)?conversation(?:\/|$)/.test(url.pathname);
    }
    return /\/api\/(?:organizations\/[^/]+\/)?chat_conversations(?:\/[^/]+)?\/(?:completion|message|messages)(?:\/|$)/.test(url.pathname)
      || /\/api\/append_message(?:\/|$)/.test(url.pathname);
  }

  // ChatGPT sends the composer draft to these typeahead routes on every keystroke.
  // They must be sanitized like any other chat request so a fully typed value never
  // leaves in cleartext; they are recognized explicitly because the payload key is
  // `input_text` rather than a message array.
  function isDraftRequest(url) {
    if (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") {
      return /\/backend-(?:api|alt|anon)\/conversation\/experimental\/generate_(?:entity_)?autocompletions(?:_anon)?(?:\/|$)/.test(url.pathname);
    }
    return false;
  }

  function looksLikeJson(body, contentType) {
    if (typeof body !== "string") return false;
    const trimmed = body.trimStart();
    return contentType.toLowerCase().includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[");
  }

  function askExtension(detail) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        document.removeEventListener(RESPONSE_EVENT, onResponse, true);
        reject(new Error("Privacy Shield did not answer in time; the request was blocked."));
      }, TIMEOUT_MS);
      function onResponse(event) {
        if (!event.detail || event.detail.id !== id) return;
        clearTimeout(timer);
        document.removeEventListener(RESPONSE_EVENT, onResponse, true);
        if (event.detail.ok) resolve(event.detail);
        else reject(new Error(event.detail.error || "Privacy Shield blocked the request."));
      }
      document.addEventListener(RESPONSE_EVENT, onResponse, true);
      document.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: { ...detail, id } }));
    });
  }

  async function protectedBody(url, method, body, contentType = "") {
    const parsedUrl = providerUrl(url, method);
    if (!parsedUrl) return null;
    const knownChatRequest = isKnownChatRequest(parsedUrl) || isDraftRequest(parsedUrl);
    if (typeof body !== "string") {
      if (knownChatRequest) throw new Error("Privacy Shield blocked a chat request whose body it could not inspect.");
      return null;
    }
    if (!knownChatRequest && !looksLikeJson(body, contentType)) return null;
    return askExtension({ url: parsedUrl.href, method: String(method), body, contentType });
  }

  if (!window.fetch[PATCHED]) {
    const nativeFetch = window.fetch.bind(window);
    const wrappedFetch = async function privacyShieldFetch(input, init) {
      const request = input instanceof Request ? input : null;
      const url = request ? request.url : String(input);
      const method = init?.method || request?.method || "GET";
      const parsedUrl = providerUrl(url, method);
      if (!parsedUrl) return nativeFetch(input, init);

      let body = init?.body;
      if (body === undefined && request) body = await request.clone().text();
      const contentType = new Headers(init?.headers || request?.headers).get("content-type") || "";
      const result = await protectedBody(url, method, body, contentType);
      if (!result) return nativeFetch(input, init);

      if (request) {
        const replacement = new Request(request, { ...init, body: result.body });
        return nativeFetch(replacement);
      }
      return nativeFetch(input, { ...init, body: result.body });
    };
    Object.defineProperty(wrappedFetch, PATCHED, { value: true });
    window.fetch = wrappedFetch;
  }

  const xhrMeta = new WeakMap();
  if (!XMLHttpRequest.prototype.send[PATCHED]) {
    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function privacyShieldOpen(method, url, async = true, ...rest) {
      xhrMeta.set(this, { method, url: new URL(String(url), location.href).href, async });
      return nativeOpen.call(this, method, url, async, ...rest);
    };
    const wrappedSend = function privacyShieldSend(body) {
      const meta = xhrMeta.get(this);
      const parsedUrl = meta ? providerUrl(meta.url, meta.method) : null;
      if (!parsedUrl) return nativeSend.call(this, body);
      if (meta.async === false) throw new Error("Privacy Shield blocks synchronous chat requests.");
      protectedBody(meta.url, meta.method, body)
        .then((result) => nativeSend.call(this, result ? result.body : body))
        .catch((error) => {
          this.dispatchEvent(new CustomEvent("privacyshielderror", { detail: error.message }));
          console.error("[Privacy Shield]", error);
        });
      return undefined;
    };
    Object.defineProperty(wrappedSend, PATCHED, { value: true });
    XMLHttpRequest.prototype.send = wrappedSend;
  }
})();
