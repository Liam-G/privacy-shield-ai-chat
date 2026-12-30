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

  // Gemini sends file contents to a separate host.
  const UPLOAD_HOSTS = new Map([["gemini.google.com", "content-push.googleapis.com"]]);

  function isUploadHost(url) {
    return UPLOAD_HOSTS.get(location.hostname) === url.hostname;
  }

  function providerUrl(rawUrl, method) {
    if (String(method || "GET").toUpperCase() !== "POST") return null;
    let url;
    try {
      url = new URL(rawUrl, location.href);
    } catch {
      return null;
    }
    return url.protocol === "https:" && (ALLOWED_HOSTS.has(url.hostname) || isUploadHost(url)) ? url : null;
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
      return /\/api\/(?:chat|trpc\/(?:message|chat)\.[\w.,-]+|conversations(?:\/[^/]+)?\/(?:messages|completion|chat)|v1\/chat)(?:\/|$)/.test(url.pathname);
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

  // The file itself then goes to a storage host with PUT, out of reach from here.
  function isUploadStart(url) {
    return (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com")
      && /^\/backend-(?:api|alt|anon)\/files\/?$/.test(url.pathname);
  }

  function isUploadRequest(url) {
    if (isUploadHost(url)) return true;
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

    const ask = async (bodyKind, sentBody, uploadRequest = false) => {
      const reply = await askExtension({
        url: parsedUrl.href,
        method: String(method),
        body: sentBody,
        contentType: normalizedContentType,
        bodyKind,
        knownChatRequest,
        uploadRequest
      });
      return reply.passThrough ? null : reply;
    };

    const readable = typeof normalizedBody === "string" && !isBinaryOrFormData(normalizedBody, normalizedContentType);
    const isJson = readable && looksLikeJson(normalizedBody, normalizedContentType);
    const isForm = readable && looksLikeFormUrlEncoded(normalizedBody, normalizedContentType);

    if (isUploadStart(parsedUrl) && isJson) return ask("upload-start", normalizedBody);
    if (uploadEndpoint && !isJson && !isForm) {
      const empty = normalizedBody === undefined || normalizedBody === null || normalizedBody === "";
      return empty && !isUploadHost(parsedUrl) ? null : ask("upload", null, true);
    }
    if (!readable) return knownChatRequest ? ask("unreadable", null) : null;
    if (!knownChatRequest && !isJson && !isForm) return null;
    return ask(isForm && !isJson ? "form" : "json", normalizedBody);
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
      if (body === undefined && request?.body !== null && request) {
        // Read text only: decoding a file as text would make it look inspectable.
        const text = /json|text|x-www-form-urlencoded/i.test(contentType) || !contentType;
        body = text ? await request.clone().text() : request.body ?? request;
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
