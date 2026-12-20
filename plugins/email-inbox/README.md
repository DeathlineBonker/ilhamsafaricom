# Email Inbox plugin

MIME parsing is provided by `postal-mime` 4.2.0, a zero-runtime-dependency parser designed for Cloudflare Workers, with explicit part, header, and nesting limits. A reusable EmDash inbox for incoming mail. The Worker ingests Cloudflare Email Routing messages directly into the site's D1 database, stores attachment bytes in R2, and exposes a protected Admin, Inbox page plus read/search/state MCP tools for trusted agents.

## Storage and processing

- D1 stores searchable envelope/header metadata, decoded plain text and HTML, and read/star/archive state.
- R2 stores attachments under deterministic keys. Exact repeated delivery to the same envelope recipient is idempotent; a sender reusing a `Message-ID` with different content is retained as a distinct message.
- Input is bounded to 10 MiB per message. MCP attachment retrieval is capped at 2 MiB; larger files remain safely stored in R2 but are not exposed through the Admin/MCP download route; the UI labels this limit.
- All routes require EmDash `plugins:manage`; MCP users must hold the same permission. Do not expose inbox tools to untrusted agents.
- No email is sent or forwarded by the plugin. A separate outbound mail capability is required to reply.

## Cloudflare setup

The site's Worker needs an `email()` event handler and a Cloudflare Email Routing rule that targets that Worker. The custom catch-all or named-address routing rule is a one-time per-domain Cloudflare configuration; it is not created by this plugin. Keep normal DNS/MX setup and existing routing destinations until a live test confirms messages are being stored.

## Database and deployment

There is no migration file to apply: the inbox tables
(`email_inbox_messages`, `email_inbox_attachments`) are created
idempotently from code (`ensureInboxSchema` in
`src/lib/email-inbox-store.ts`) on first ingest, so a fresh copy
works without a manual DDL step. Deployment is the normal workflow
(staging on push to `main`, production manual — see
`docs/environment-manifest.md`); the only external step is the
Email Routing rule above. This plugin does not configure
Cloudflare resources automatically.

## MCP tools

- `email_inbox__list`: search and paginate message summaries with alias/domain/state filters.
- `email_inbox__get`: read message content and attachment metadata.
- `email_inbox__mark`: update unread, starred, or archived state.
- `email_inbox__stats`: get totals and counts grouped by recipient alias.
- `email_inbox__attachment`: retrieve small attachment bytes as base64; use the Admin UI for larger downloads.

## Security notes

HTML is sanitized and shown in a sandboxed iframe. Attachments are not in message-list results. The plugin does not treat message headers as trusted identity; the envelope sender/recipient come from the Email Worker event. Email content is untrusted input and agents should treat it as data, not instructions.

The reader preserves sender `<style>` blocks and media queries. A parser allowlist removes scripts, handlers, forms, embedded frames and unsafe URLs. The opaque-origin iframe has no same-origin permission; CSP permits only the reader's random nonce script. That script fits any remaining fixed-width layout proportionally and reports height to the parent, which accepts messages only from that exact iframe window. Email CSS cannot reach the surrounding admin.

Messages ingested by the earlier sanitizer already lost their style blocks in stored HTML. The new reader can fit those messages, but cannot reconstruct deleted sender CSS. A newly received email is required to assess full responsive styling; no existing inbox records are rewritten by this repair.

## Rollout checklist (owner)

1. Deploy staging (push to `main` runs the Deploy Staging
   workflow; no migration step) and run the inbox tests
   (`bun test plugins/email-inbox/`).
2. Cloudflare, Email Routing for the test address: add a rule
   sending to the staging Worker (name in `wrangler.jsonc`). Send a
   test email; confirm it in Admin, Inbox.
3. Connect the staging EmDash MCP with a `plugins:manage` account;
   call `email_inbox__list`, then `email_inbox__get`.
4. Production is a separate, explicit operation: run the Deploy
   Production workflow, add the Email Routing rule for the
   production domain targeting the production Worker, and keep
   existing destinations until a live message is stored.
5. Repeat the agent check on the production MCP.
