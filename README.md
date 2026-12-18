# ilhamsafaricom

Website + Self Dev Quest community — EmDash CMS (Astro + Cloudflare
Workers, D1, R2), member auth Better Auth, payment and Mailketing as
generic plugins.

**The codebase declares the whole system.** Staging and production
are the same system; the only allowed differences are listed in
[`docs/environment-manifest.md`](docs/environment-manifest.md), which
also lists every var, secret name, binding, and the external
checklist. A parity test enforces it. There is no manual dashboard
step in the system.

## Copy this system

1. Clone the repo. Create the Cloudflare resources (Worker, D1, R2,
   KV namespaces) and put their names/IDs + your custom domains in
   `wrangler.jsonc` (staging and production blocks).
2. Create GitHub Environments `staging` and `production`; fill every
   required secret from the manifest §2 in both (values differ per
   environment, names identical).
3. External checklist (manifest §5): Cloudflare zone/DNS, one Google
   OAuth client per environment with both redirect URIs, Turnstile
   widget per hostname.
4. Run the **Deploy Staging** workflow (push to `main` also deploys
   staging). It validates secrets, runs the test suite, applies the
   `ba_*` + bootstrap migrations, deploys with secrets synced
   atomically, and machine-verifies the result.
5. First owner: the first EmDash admin who signs in to the community
   claims ownership through the link ceremony in Manage. No email or
   name is in code.
6. Production: run **Deploy Production** manually. Same workflow
   pattern, same system.

## Definition of green

Workflow green + parity test green + post-deploy machine
verification green + login matrix visually verified (anonymous,
owner, member, staff, subscriber, both session-mismatch directions,
switch account, sign-out both doors, reload persistence — identical
list on staging and production). A page rendering alone is never
green.

## Auth model

- Community members (every tier): Better Auth, one obvious Sign in
  door; signing in makes someone a member.
- Internal team / CMS admin: EmDash auth, hidden entry (footer Admin
  link). An EmDash session alone is **not** a community sign-in.
- Staff rights in Manage come from a trusted identity link
  (both-sessions ceremony), never from email alone.
- Sign out closes both doors; Switch account closes the member door
  only.

## Plugins

- `plugins/community` — Self Dev Quest community (feed, classroom,
  calendar, members, quests, leaderboards, plans, Manage, MCP).
- `plugins/payment` — generic payment service for any seller plugin;
  community is one seller. Buyer chooses a payment method, never a
  gateway.
- `plugins/mailketing` — transactional email transport; token is
  plugin settings data in the EmDash admin, not an env secret.
- `plugins/email-inbox`, `plugins/connected-apps` — supporting
  plugins.

Business configuration (prices, bank account, Moota, Mailketing
token, content) lives in Manage/admin per environment — it is data,
not code, and differs by design.

## Commands

```bash
npm run dev        # dev server (http://localhost:4321)
npm run typecheck  # astro check
bun test plugins/  # test suite (also the workflow gate)
npm run build      # build (SITE_ENV + CLOUDFLARE_ENV select environment)
```

Deploys happen through GitHub Actions only — never `wrangler deploy`
by hand, never secrets installed by hand in Cloudflare.
