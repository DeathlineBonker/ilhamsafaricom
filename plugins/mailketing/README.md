# Mailketing Email Sender Plugin

Zero-patch, edge-native transactional email delivery via the Mailketing API v2 for EmDash CMS.
Mailketing is the courier only: each sending plugin owns its own email content and rules.

## Features
- Implements exclusive `email:deliver` EmDash hook.
- Direct HTTPS calls to `https://api.mailketing.co.id/api/v2/send`.
- Edge-native on Cloudflare Workers (`workerd`); no Node.js TCP/socket dependencies.
- Detailed error messages extracted on HTTP 4xx/5xx responses.

## Configuration
Plugin settings in the EmDash admin (Mailketing plugin), per
environment — no env secrets:
- API token: Bearer token from Mailketing Dashboard → Settings → API Email.
- From email: sender email (domain must be verified in Mailketing);
  the field's placeholder example comes from `mailFromEmail` in
  `site.config.ts`.
- From name: sender display name; defaults to `mailFromName` in
  `site.config.ts` (the one identity config — a copy changes it
  there, not here). A value saved in plugin settings overrides the
  config default.
