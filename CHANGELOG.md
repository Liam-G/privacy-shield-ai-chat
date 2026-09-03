# Changelog

## [0.2.0] - 2026-09-03

- Inspect every JSON POST to the provider origin, not only known chat routes.
- Per-tab alias scope that migrates to the conversation once it has an ID.
- Restored cleartext rendered in a closed shadow root.
- Validation of sender, target, size, and schema at the background boundary.
- Regression test: an existing alias cannot suppress detection of a new value.

## [0.1.0]

- Initial prototype: fetch/XHR interception on ChatGPT and Claude, rule-based detection, session alias vault, popup settings.
