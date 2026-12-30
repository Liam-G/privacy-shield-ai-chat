# Changelog

## [0.3.2] - 2026-12-30

Values that 0.3.0 replaced and 0.3.1 let through. Update from 0.3.1.

- Passwords starting with `$`, `<`, `{`, `%`, `env.`, or `secrets.` were taken for placeholders. Only a complete placeholder, such as `$DB_PASSWORD` or `${{ secrets.DB }}`, is left alone now.
- A phone number directly before a UUID was skipped.
- An address after words like "I live on" was skipped, and so were many addresses written entirely in lowercase or uppercase.
- Names after a label such as `name:` were skipped when written in lowercase or when the first name is also a type name (`Long John`). Lowercase names now work after Italian, French, and German labels too.

## [0.3.1] - 2026-12-30

Fixes for 0.3.0. Update before using it: the first three lost data or let it through.

- **Data loss on upgrade.** 0.3.0 dropped mappings kept "on this device" after 7 days without use and beyond 2,000 entries, so aliases in older conversations could never be restored. They no longer expire, and the limit is 10,000 again.
- **Empty uploads.** With the extension paused, files were sent to the provider without content.
- **Card numbers followed by an expiry date or CVV** were not detected.
- **Overlapping matches** could leave the end of a sensitive value in cleartext. They are now replaced together, also next to an existing alias.
- **Uploads that go to a separate host** (ChatGPT, Gemini) were not noticed.
- **Le Chat** tRPC requests were not recognized as chat requests, so unreadable ones were not blocked.
- **Freezes.** A few kilobytes of dotted text took seconds to scan, and a log with one IP address on 2,000 lines took over 8 seconds.
- **False positives.** Dates, millisecond timestamps, message IDs, `name: string` in code, npm scopes, and phrases such as "sent via" are left alone. Rewritten message IDs could make a request fail.
- New **Block file uploads** switch, separate from Fail closed, on by default.
- New detection: Italian and French street addresses, IPv6, passwords in connection URLs, Google OAuth, npm, PyPI, and more GitHub and Stripe keys, Italian and German name labels and titles.
- An alias is restored only on the provider where it was created.
- Documented that restored values are readable by the provider's page.
- End-to-end tests load the extension into Chromium against a React page.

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
