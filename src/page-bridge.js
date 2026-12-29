(() => {
  "use strict";

  const REQUEST_EVENT = "privacy-shield:request:v1";
  const RESPONSE_EVENT = "privacy-shield:response:v1";
  const PATCHED = Symbol.for("privacy-shield.network-patched");
  const TIMEOUT_MS = 10_000;
  const ALLOWED_HOSTS = new Set([
    "chatgpt.com",
    "chat.openai.com",
    "claude.ai",
    "gemini.google.com",
    "chat.mistral.ai"
  ]);

  function providerUrl(rawUrl, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return null;
    let url;
    try {
      url = new URL(rawUrl, location.href);
    } catch {
      return null;
    }
    return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) ? url : null;
  }

  function isKnownChatRequest(url) {
    if (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") {
      return /\/backend-(?:api|alt|anon)\/(?:f\/)?conversation(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "claude.ai") {
      return /\/api\/(?:organizations\/[^/]+\/)?chat_conversations(?:\/[^/]+)?\/(?:completion|message|messages)(?:\/|$)/.test(url.pathname)
        || /\/api\/append_message(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "gemini.google.com") {
      return /\/_\/BardChatUi\/data\/(?:.*\/StreamGenerate|batchexecute)(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "chat.mistral.ai") {
      return /\/api\/(?:chat|trpc\/(?:message|chat)\.|conversations(?:\/[^/]+)?\/(?:messages|completion|chat)|v1\/chat)(?:\/|$)/.test(url.pathname);
    }
    return false;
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

  function isUploadRequest(url) {
    if (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") {
      return /\/backend-(?:api|alt|anon)\/files(?:\/|$)/.test(url.pathname)
        || /\/upload(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "claude.ai") {
      return /\/api\/(?:organizations\/[^/]+\/)?(?:upload|convert_document|files)(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "gemini.google.com") {
      return /\/(?:_\/BardChatUi\/)?upload(?:\/|$)/.test(url.pathname);
    }
    if (url.hostname === "chat.mistral.ai") {
      return /\/api\/(?:files|upload|attachments)(?:\/|$)/.test(url.pathname);
    }
    return false;
  }

  function isBinaryOrFormData(body, contentType = "") {
    const ct = String(contentType || "").toLowerCase();
    if (/^(?:multipart\/form-data|application\/octet-stream)\b/.test(ct)) return true;
    if (body === null || body === undefined) return false;
    if (typeof FormData !== "undefined" && body instanceof FormData) return true;
    if (typeof Blob !== "undefined" && body instanceof Blob) return true;
    if (typeof ArrayBuffer !== "undefined" && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) return true;
    if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return true;
    return false;
  }

  function looksLikeJson(body, contentType = "") {
    if (typeof body !== "string") return false;
    const trimmed = body.trimStart();
    return String(contentType || "").toLowerCase().includes("json")
      || trimmed.startsWith("{")
      || trimmed.startsWith("[");
  }

  function looksLikeFormUrlEncoded(body, contentType = "") {
    if (typeof body !== "string") return false;
    return String(contentType || "").toLowerCase().includes("application/x-www-form-urlencoded")
      || /(?:^|&)f\.req=/.test(body);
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
    const uploadEndpoint = isUploadRequest(parsedUrl);

    let normalizedBody = body;
    let normalizedContentType = contentType;
    if (typeof URLSearchParams !== "undefined" && normalizedBody instanceof URLSearchParams) {
      normalizedBody = normalizedBody.toString();
      if (!normalizedContentType) normalizedContentType = "application/x-www-form-urlencoded";
    }

    if (isBinaryOrFormData(normalizedBody, normalizedContentType)) {
      if (knownChatRequest || uploadEndpoint) {
        const res = await askExtension({
          url: parsedUrl.href,
          method: String(method),
          body: null,
          contentType: normalizedContentType,
          bodyKind: "upload",
          knownChatRequest,
          uploadRequest: true
        });
        return res.passThrough ? null : res;
      }
      return null;
    }

    if (typeof normalizedBody !== "string") {
      if (knownChatRequest) {
        const res = await askExtension({
          url: parsedUrl.href,
          method: String(method),
          body: null,
          contentType: normalizedContentType,
          bodyKind: "unreadable",
          knownChatRequest,
          uploadRequest: uploadEndpoint
        });
        return res.passThrough ? null : res;
      }
      return null;
    }

    const isJson = looksLikeJson(normalizedBody, normalizedContentType);
    const isForm = looksLikeFormUrlEncoded(normalizedBody, normalizedContentType);
    if (!knownChatRequest && !isJson && !isForm) return null;

    const bodyKind = isForm && !isJson ? "form" : "json";
    const res = await askExtension({
      url: parsedUrl.href,
      method: String(method),
      body: normalizedBody,
      contentType: normalizedContentType,
      bodyKind,
      knownChatRequest
    });
    return res.passThrough ? null : res;
  }

  if (typeof window !== "undefined" && window.fetch && !window.fetch[PATCHED]) {
    const nativeFetch = window.fetch.bind(window);
    const wrappedFetch = async function privacyShieldFetch(input, init) {
      const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
      const url = request ? request.url : String(input);
      const method = init?.method || request?.method || "GET";
      const parsedUrl = providerUrl(url, method);
      if (!parsedUrl) return nativeFetch(input, init);

      const contentType = new Headers(init?.headers || request?.headers).get("content-type") || "";
      let body = init?.body;
      if (body === undefined && request && !/^(?:multipart\/form-data|application\/octet-stream)\b/i.test(contentType)) {
        body = await request.clone().text();
      }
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
  if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype && !XMLHttpRequest.prototype.send[PATCHED]) {
    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const nativeSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function privacyShieldOpen(method, url, async = true, ...rest) {
      xhrMeta.set(this, {
        method,
        url: new URL(String(url), location.href).href,
        async,
        contentType: ""
      });
      return nativeOpen.call(this, method, url, async, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function privacyShieldSetRequestHeader(name, value) {
      const meta = xhrMeta.get(this);
      if (meta && String(name).toLowerCase() === "content-type") {
        meta.contentType = String(value);
      }
      return nativeSetRequestHeader.call(this, name, value);
    };

    const wrappedSend = function privacyShieldSend(body) {
      const meta = xhrMeta.get(this);
      const parsedUrl = meta ? providerUrl(meta.url, meta.method) : null;
      if (!parsedUrl) return nativeSend.call(this, body);
      if (meta.async === false) throw new Error("Privacy Shield blocks synchronous chat requests.");
      protectedBody(meta.url, meta.method, body, meta.contentType)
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
