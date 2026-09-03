# Chrome Web Store listing

Copy for the Developer Dashboard. Keep this file in sync with `manifest.json` and `PRIVACY.md`.

## Store listing

**Name**
Privacy Shield for AI Chat

**Summary** (132 characters max)
Anonymize sensitive text before it is sent to ChatGPT or Claude and restore it locally in the page.

**Category**
Productivity › Tools (alternative: Privacy & Security)

**Language**
English

**Detailed description**

Privacy Shield for AI Chat is a local layer between you and the AI models you use every day. It replaces sensitive values in the messages you type into ChatGPT and Claude with opaque aliases before the message leaves your browser, then restores the original text in the page for you.

The provider only sees something like ⟦PSH_EMAIL_A1b2…⟧. You keep seeing the real email.

WHAT IT PROTECTS
• Emails, phone numbers, usernames
• IBANs, payment cards, Swiss AHV numbers
• Identity numbers and dates of birth
• Names, companies, street addresses
• API keys, tokens, private keys, passwords
• Any custom term you add: client names, codenames, private phrases

HOW IT WORKS
• Runs only on chatgpt.com, chat.openai.com, and claude.ai
• Rewrites outgoing chat requests inside your browser
• Keeps the alias mapping on your device; wiped when Chrome closes by default
• Blocks a request rather than sending it if it cannot be inspected
• Shows a badge confirming each message was checked

WHAT IT DOES NOT DO
• No servers, accounts, analytics, telemetry, or remote code
• Requests only the "storage" permission

KNOWN LIMITS
Detection is rule-based. Unlabeled names may be missed; add them under "Always replace". Only typed text is covered: uploads, images, voice, and tools reach the provider unchanged.

Open source under the MIT license:
https://github.com/Liam-G/privacy-shield-ai-chat

## Privacy practices tab

**Single purpose description**
Replace sensitive values in messages typed into ChatGPT and Claude with local aliases before the message is sent, and restore the original values in the page for the user.

**Permission justifications**

- `storage`: Stores the user's settings (on/off, protected categories, fail-closed preference, custom terms) and the local alias-to-value mapping needed to restore aliases in the rendered conversation. Session storage is used by default; local storage only if the user opts in. Nothing is synced.
- Content scripts on `https://chatgpt.com/*`, `https://chat.openai.com/*`, `https://claude.ai/*`: Required to intercept outgoing chat requests on those pages (page-world fetch/XHR wrapper) and to restore aliases in rendered assistant text. No other hosts are accessed. No `host_permissions` are requested.

**Remote code**
No, I am not using remote code.

**Data usage** (check all that apply)
The extension does not collect or transmit any user data. Select **none** of the data types. Tick all three certifications:

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL**
https://github.com/Liam-G/privacy-shield-ai-chat/blob/main/PRIVACY.md

## Assets

- Icon 128×128: `icons/icon-128.png` (in the package)
- Screenshot 1280×800: `store/screenshots/01-screenshot-1280x800.png`
- Small promo tile 440×280: `store/small-tile-440x280.png`
- Marquee promo tile 1400×560: `store/marquee-1400x560.png`

Sources and render instructions are in `store/design/` and `store/screenshots/README.md`.

## Distribution

- Visibility: Public
- Regions: All regions
- Pricing: Free

## Submission checklist

1. `npm test && npm run check`
2. Bump `version` in `manifest.json` and `package.json`, update `CHANGELOG.md`
3. `npm run package` → `dist/privacy-shield-ai-chat-<version>.zip`
4. Upload the zip in the Developer Dashboard
5. Paste the copy above into the Store listing and Privacy practices tabs
6. Upload screenshots
7. Submit for review. Typical review time for a `storage`-only extension with no remote code is a few days.
