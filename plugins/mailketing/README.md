# Mailketing Email Sender Plugin

Zero-patch, edge-native transactional email delivery via the Mailketing API v2 for Emdash CMS.

## Features
- Implements exclusive `email:deliver` Emdash hook.
- Direct HTTPS calls to `https://api.mailketing.co.id/api/v2/send`.
- Edge-native on Cloudflare Workers (`workerd`); no Node.js TCP/socket dependencies.
- Detailed error messages extracted on HTTP 4xx/5xx responses.

## Configuration
Plugin settings in the EmDash admin (Mailketing plugin), per
environment — no env secrets:
- API token: Bearer token from Mailketing Dashboard → Settings → API Email.
- From email: sender email (domain must be verified in Mailketing).
- From name: sender display name (e.g. "Ilham Safari").
