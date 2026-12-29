# Privacy Policy for Privacy Shield for AI Chat

Last updated: 2026-12-29

Privacy Shield for AI Chat is provided by webcracy SNC (`https://webcracy.ch`).

## Purpose

The extension has one purpose: to replace sensitive values in messages you type into ChatGPT, Claude, Gemini, and Le Chat with opaque aliases before the message leaves your browser, and to restore the original values in the page for you.

## What the extension does

- runs only on `chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, and `chat.mistral.ai`;
- inspects outgoing chat requests inside your browser and replaces detected sensitive values with random aliases;
- keeps a bounded LRU alias mapping in your browser's extension storage;
- restores the original values in the rendered conversation, locally.

## Data we collect

None. The extension never transmits anything to webcracy SNC or any third party. It contains no analytics, telemetry, advertising, or remote code.

## Data stored on your device

- **Until Chrome closes (default):** the alias mapping is kept in `chrome.storage.session` and deleted when the browser exits.
- **On this device (optional):** the mapping is kept in `chrome.storage.local`. It is never synced.
- Mappings are bounded in size (oldest unused entries are automatically evicted) and expired after inactivity.
- Your settings and any custom terms you enter are stored locally for the same purpose.

**Clear** (per conversation scope) and **Clear all mappings** in the popup delete stored mappings immediately. Uninstalling removes all storage.

## Data sent to AI providers

Detected sensitive values are replaced by aliases; the rest of your message is sent as typed. The alias mapping is never included. File uploads, images, and voice input cannot be scanned: when **Fail closed** is enabled, detected file uploads are blocked; when disabled, they reach the provider unchanged and a warning badge is shown.

## Permissions

- `storage`: settings and the local alias mapping.
- Content scripts on the five provider hosts above: to intercept chat requests and restore aliases. No other host access is requested.

## Changes

Updates to this policy are published in the project repository with a new revision date.

## Contact

webcracy SNC · `https://webcracy.ch` · contact@webcracy.com
