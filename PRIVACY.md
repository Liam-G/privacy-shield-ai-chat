# Privacy Policy for Privacy Shield for AI Chat

Last updated: 2026-12-30

Privacy Shield for AI Chat is provided by webcracy SNC (`https://webcracy.ch`).

## Purpose

The extension has one purpose: to replace sensitive values in messages you type into ChatGPT, Claude, Gemini, and Le Chat with opaque aliases before the message leaves your browser, and to restore the original values in the page for you.

## What the extension does

- runs only on `chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, and `chat.mistral.ai`;
- inspects outgoing chat requests inside your browser and replaces detected sensitive values with random aliases;
- keeps a bounded LRU alias mapping in your browser's extension storage;
- restores the original values in the rendered conversation, locally. Restored values are ordinary text in the provider's page, so scripts of that page can technically read them;
- restores an alias only on the provider where it was created.

## Data we collect

None. The extension never transmits anything to webcracy SNC or any third party. It contains no analytics, telemetry, advertising, or remote code.

## Data stored on your device

- **Until Chrome closes (default):** the alias mapping is kept in `chrome.storage.session` and deleted when the browser exits.
- **On this device (optional):** the mapping is kept in `chrome.storage.local`. It is never synced.
- At most 10,000 mappings are kept; the ones unused for longest are dropped first. Session mappings also expire after 7 days without use. Mappings kept on this device do not expire.
- Your settings and any custom terms you enter are stored locally for the same purpose.

**Clear** (per conversation scope) and **Clear all mappings** in the popup delete stored mappings immediately. Uninstalling removes all storage.

## Data sent to AI providers

Detected sensitive values are replaced by aliases; the rest of your message is sent as typed. The alias mapping is never included. File uploads, images, and voice input cannot be scanned: detected file uploads are blocked while **Block file uploads** is on (the default); when it is off, they reach the provider unchanged and a warning badge is shown.

## Permissions

- `storage`: settings and the local alias mapping.
- Content scripts on the five provider hosts above: to intercept chat requests and restore aliases. No other host access is requested.

## Changes

Updates to this policy are published in the project repository with a new revision date.

## Contact

webcracy SNC · `https://webcracy.ch` · contact@webcracy.com
