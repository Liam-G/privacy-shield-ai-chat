# Privacy Shield for AI Chat

[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-Install-4285F4.svg)](https://chromewebstore.google.com/detail/fgjdijkdabjpcnboenmpnbapbjhebcej)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4.svg)](manifest.json)

A local-first Chrome extension that replaces sensitive values in your ChatGPT and Claude messages with opaque aliases before they leave the browser, then restores the original text in the page for you.

Think of it as a condom for AIs: a thin protective layer between you and the model. Nothing about how you chat changes, but the personal data stays on your side.

```text
cleartext composer → extension → ⟦PSH_EMAIL_A1b2…⟧ → AI provider
cleartext browser UI ← local restoration ← ⟦PSH_EMAIL_A1b2…⟧ ← response
```

- **No servers.** No remote service, analytics, telemetry, or third-party code.
- **Minimal permissions.** Only `storage`. Runs on `chatgpt.com`, `chat.openai.com`, and `claude.ai`.
- **Reversible, locally.** The alias map stays in extension storage on your device.
- **Fail-closed.** If a chat request cannot be inspected, it is blocked.

## Install

[**Chrome Web Store**](https://chromewebstore.google.com/detail/fgjdijkdabjpcnboenmpnbapbjhebcej)

### From source

1. Clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the repository directory.
4. Reload any open ChatGPT or Claude tabs and pin **Privacy Shield**.

## How it works

1. `src/page-bridge.js` wraps `fetch` and `XMLHttpRequest` in the page world and hands every JSON POST to the extension before it is sent.
2. `src/background.js` runs `src/anonymizer.js` over the request, issues random aliases, and returns the rewritten body.
3. `src/content.js` restores aliases in rendered assistant text inside a closed shadow root.

Aliases are random, stable within a conversation, and never included in a request.

## What is detected

- emails, phone numbers, usernames;
- checksum-valid IBANs, payment cards, Swiss AHV numbers;
- labeled identity numbers and dates of birth;
- titled or labeled names, companies with a legal form, street addresses;
- IPv4 addresses, API keys, bearer/JWT tokens, private keys, labeled passwords;
- custom terms entered under **Always replace**.

Each category can be toggled in the popup.

## Limitations

- **Rule-based detection.** Unlabeled names or unusual formats may be missed. Add them under **Always replace**.
- **Typed text only.** Uploads, images, voice, connectors, and tools are not covered.
- **Transport coverage.** JSON `fetch`/XHR POSTs are inspected. WebSocket, Beacon, workers, forms, and binary bodies are not. Check for the **Checked** badge after sending.
- **ChatGPT autocomplete** is answered locally and therefore disabled, so drafts are not sent on every keystroke.
- **Streaming.** A partial alias may be visible briefly while a reply streams.
- **Provider page trust.** A compromised provider page sees your keystrokes before any request exists. The shadow DOM rendering is defense-in-depth, not a security boundary.

## Development

No build step, no runtime dependency. Node 20 or newer.

```bash
npm test          # anonymizer unit tests
npm run check     # manifest, CSP, asset, and sink checks
npm run package   # dist/privacy-shield-ai-chat-<version>.zip
```

## Privacy

Nothing is collected or transmitted. See [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE) © 2026 webcracy SNC
