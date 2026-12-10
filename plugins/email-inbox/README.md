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

Apply migration `0005_email_inbox.sql` to each environment before enabling the Email Worker route. The deployment should be staged first; production rollout and routing changes are separate, explicit operations. This plugin does not configure Cloudflare resources automatically.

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

1. Push to main; apply migration 0005 to the staging D1 (the deploy workflow does not run D1 migrations automatically) and run the inbox tests.
2. Cloudflare, Email Routing for the test address: add a rule sending to Worker `ilhamsafaricom-staging`. Send a test email; confirm it in Admin, Inbox.
3. Connect the staging EmDash MCP with a `plugins:manage` account; call `email_inbox__list`, then `email_inbox__get`.
4. Run production.yml; apply migration 0005 to the production D1; add the Email Routing rule for ilhamsafari.com targeting `ilhamsafaricom-production`. Keep existing destinations until a live message is stored.
5. Repeat the agent check on the production MCP.
