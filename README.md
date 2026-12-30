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
- **Fail-closed.** A chat request (JSON or Gemini `f.req` form-urlencoded) that cannot be inspected is blocked by default. File uploads, which can never be inspected, have their own switch: blocked by default, or sent with a visible warning.

## Install

[**Chrome Web Store**](https://chromewebstore.google.com/detail/fgjdijkdabjpcnboenmpnbapbjhebcej)

### From source

1. Clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the repository directory.
4. Reload any open ChatGPT, Claude, Gemini, or Le Chat tabs and pin **Privacy Shield**.

## How it works

1. `src/page-bridge.js` wraps `fetch` and `XMLHttpRequest` in the page world, handing JSON POSTs and Gemini `application/x-www-form-urlencoded` (`f.req`) payloads to the extension before they leave the browser, and flagging `FormData`/`Blob`/binary uploads on known upload or chat endpoints.
2. `src/background.js` and `src/vault.js` run `src/anonymizer.js` over the request, keep the alias vault (up to 10,000 entries, oldest unused dropped first), and return the rewritten body.
3. `src/content.js` restores aliases non-destructively in place on rendered `Text` nodes (preserving React Fiber references during streaming and reconciliation) and restores aliases in text you select and copy. A provider's own **Copy** button reads its internal state and may still give you the alias.

Aliases are random and stable within a conversation. The table that maps them back is never included in a request, and an alias is only restored on the provider where it was created.

## What is detected

- emails, phone numbers, usernames;
- checksum-valid IBANs (including multi-space, tab, and line-break formatting), payment cards (Luhn);
- checksum-valid national & tax IDs: Swiss AHV numbers, Italian Codice Fiscale (including omocodia), German Steuer-ID (ISO 7064 Mod 11,10), and Swiss UID / MWST (modulo-11);
- labeled identity numbers and dates of birth;
- titled or labeled names, companies with a legal form, English, German, Italian, and French street addresses;
- IPv4 and IPv6 addresses, API keys (OpenAI, Anthropic, Stripe, Google, AWS, GitHub, GitLab, npm, PyPI, Hugging Face, Slack), bearer/JWT tokens, private keys, labeled passwords, passwords inside connection URLs;
- custom terms entered under **Always replace**.

Each category can be toggled in the popup, and individual conversation scopes can be cleared independently.

## Limitations

- **Rule-based detection.** Unlabeled names or unusual formats may be missed. Add them under **Always replace**.
- **Typed text only.** Files, images, voice, connectors, and tools cannot be scanned. **Block file uploads** is on by default (`Upload blocked`); when you turn it off, files are sent and a **File upload not scanned** badge is shown. Upload detection relies on the providers' current endpoints and can miss a new one.
- **Transport coverage.** JSON and `application/x-www-form-urlencoded` `fetch`/XHR POSTs are inspected. WebSocket, Beacon, and workers are not. Check for the **Checked** badge after sending.
- **ChatGPT autocomplete** drafts are intercepted and sanitized before leaving the browser.
- **Streaming.** A partial alias may be visible briefly while a reply streams before completing.
- **Provider page trust.** The provider's page sees your keystrokes before any request exists, and restored values are ordinary text in that page, so its scripts can read them. The extension controls what chat requests contain, not what a page could do on purpose.

## Development

No build step, no runtime dependencies. Node 20 or newer.

```bash
npm test          # anonymizer, vault, page-bridge, and content-script unit tests
npm run check     # manifest, CSP, asset, and dangerous-sink checks
npm run verify    # run all tests + extension checks
npm run test:e2e  # load the extension into real Chromium (npm install, then npx playwright-core install chromium)
npm run package   # build dist/privacy-shield-ai-chat-<version>.zip
```

## Privacy

Nothing is collected or transmitted. See [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE) © 2026 webcracy SNC
