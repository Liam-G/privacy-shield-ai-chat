# Changelog

## [0.3.0] - 2026-12-29

- **Multi-provider expansion**: Added support for **Google Gemini** (`gemini.google.com`, including `application/x-www-form-urlencoded` `f.req` nested JSON payloads on `StreamGenerate` and `batchexecute`) and **Mistral Le Chat** (`chat.mistral.ai`) alongside ChatGPT and Claude.
- **Upload detection & warnings**: Detects `FormData`, `Blob`, `ArrayBuffer`, `ReadableStream`, and `multipart/form-data` uploads on known chat/upload endpoints — blocking them clearly when Fail closed is enabled (`Upload blocked`) or surfacing a non-silent warning badge (`File upload not scanned`) when Fail closed is off.
- **React-safe & copy-safe DOM restoration**: Replaced destructive `<privacy-shield-text>` Shadow DOM node replacement with non-destructive in-place `Text` node restoration, `WeakMap` state tracking, streaming-safe re-restoration from local cache, and a `copy` event handler so text selection and copy-paste work cleanly without breaking React reconciliation.
- **Scalable bounded vault (`src/vault.js`)**: Added configurable bounded capacity (`MAX_VAULT_ENTRIES = 2000`) with O(1) `Map`-based LRU & TTL eviction, in-memory token/scope indexes, vault usage stats, and per-scope clear controls in the popup.
- **Expanded PII & secret detection**: Added checksum-validated **Italian Codice Fiscale** (including omocodia), **German Steuer-ID** (ISO 7064 Mod 11,10 + digit distribution rules), **Swiss UID / MWST** (modulo-11), flexible whitespace/tab/newline mid-sentence IBAN matching, and **Anthropic** (`sk-ant-`), **HuggingFace** (`hf_`), and **GitLab** (`glpat-`) API token patterns.
- **Tests & CI/Release**: Added `vault.test.js`, `bridge.test.js`, `content.test.js`, expanded `anonymizer.test.js`, and added GitHub Actions CI (`ci.yml`) and tag release (`release.yml`) workflows.

## [0.2.0] - 2026-09-03

- Inspect every JSON POST to the provider origin, not only known chat routes.
- Per-tab alias scope that migrates to the conversation once it has an ID.
- Restored cleartext rendered in a closed shadow root.
- Validation of sender, target, size, and schema at the background boundary.
- Regression test: an existing alias cannot suppress detection of a new value.

## [0.1.0]

- Initial prototype: fetch/XHR interception on ChatGPT and Claude, rule-based detection, session alias vault, popup settings.
