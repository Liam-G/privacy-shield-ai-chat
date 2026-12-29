# Privacy Shield for AI Chat

[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4.svg)](https://chromewebstore.google.com/detail/fgjdijkdabjpcnboenmpnbapbjhebcej)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4.svg)](manifest.json)

A local-first Chrome extension that replaces sensitive values in your **ChatGPT**, **Claude**, **Gemini**, and **Le Chat** messages with opaque aliases before they leave the browser, then restores the original text in the page for you.

Think of it as a condom for AIs: a thin protective layer between you and the model. Nothing about how you chat changes, but the personal data stays on your side.

```text
cleartext composer → extension → ⟦PSH_EMAIL_A1b2…⟧ → AI provider
cleartext browser UI ← local restoration ← ⟦PSH_EMAIL_A1b2…⟧ ← response
```

- **No servers.** No remote service, analytics, telemetry, or third-party code.
- **Minimal permissions.** Only `storage`. Runs exclusively on `chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, and `chat.mistral.ai`.
- **Reversible, locally.** The bounded LRU alias vault stays in extension storage on your device, with per-conversation scope clearing.
- **Fail-closed.** If a chat request (JSON or Gemini `f.req` form-urlencoded) or file upload cannot be inspected, it is blocked by default — or clearly flagged when Fail closed is off.

## Install

[**Chrome Web Store**](https://chromewebstore.google.com/detail/fgjdijkdabjpcnboenmpnbapbjhebcej)

### From source

1. Clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the repository directory.
4. Reload any open ChatGPT, Claude, Gemini, or Le Chat tabs and pin **Privacy Shield**.

## How it works

1. `src/page-bridge.js` wraps `fetch` and `XMLHttpRequest` in the page world, handing JSON POSTs and Gemini `application/x-www-form-urlencoded` (`f.req`) payloads to the extension before they leave the browser, and flagging `FormData`/`Blob`/binary uploads on known upload or chat endpoints.
2. `src/background.js` and `src/vault.js` run `src/anonymizer.js` over the request, maintain an O(1)-indexed bounded LRU/TTL alias vault (`MAX_VAULT_ENTRIES = 2000`), and return the rewritten body.
3. `src/content.js` restores aliases non-destructively in place on rendered `Text` nodes (preserving React Fiber references during streaming and reconciliation) and intercepts `copy` events so copying text always yields clean restored cleartext.

Aliases are random, stable within a conversation, and never included in a request.

## What is detected

- emails, phone numbers, usernames;
- checksum-valid IBANs (including multi-space, tab, and line-break formatting), payment cards (Luhn);
- checksum-valid national & tax IDs: Swiss AHV numbers, Italian Codice Fiscale (including omocodia), German Steuer-ID (ISO 7064 Mod 11,10), and Swiss UID / MWST (modulo-11);
- labeled identity numbers and dates of birth;
- titled or labeled names, companies with a legal form, street addresses;
- IPv4 addresses, API keys (OpenAI, Anthropic `sk-ant-`, Stripe, Google, AWS, GitHub, GitLab `glpat-`, HuggingFace `hf_`, Slack), bearer/JWT tokens, private keys, labeled passwords;
- custom terms entered under **Always replace**.

Each category can be toggled in the popup, and individual conversation scopes can be cleared independently.

## Limitations

- **Rule-based detection.** Unlabeled names or unusual formats may be missed. Add them under **Always replace**.
- **Typed text only.** File uploads, images, voice, connectors, and tools cannot be scanned. With **Fail closed** enabled, detected file/binary uploads on chat or upload endpoints are blocked (`Upload blocked`); when disabled, a non-silent **File upload not scanned** warning badge is shown.
- **Transport coverage.** JSON and `application/x-www-form-urlencoded` `fetch`/XHR POSTs are inspected. WebSocket, Beacon, and workers are not. Check for the **Checked** badge after sending.
- **ChatGPT autocomplete** drafts are intercepted and sanitized before leaving the browser.
- **Streaming.** A partial alias may be visible briefly while a reply streams before completing.
- **Provider page trust.** A compromised provider page sees your keystrokes before any request exists.

## Development

No build step, no runtime dependencies. Node 20 or newer.

```bash
npm test          # anonymizer, vault, page-bridge, and content-script unit tests
npm run check     # manifest, CSP, asset, and dangerous-sink checks
npm run verify    # run all tests + extension checks
npm run package   # build dist/privacy-shield-ai-chat-<version>.zip
```

## Privacy

Nothing is collected or transmitted. See [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE) © 2026 webcracy SNC
