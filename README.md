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

The three essential documents, one job each, no duplicated content:

- This README — what the system is, how to copy/run it, auth model.
- [`docs/environment-manifest.md`](docs/environment-manifest.md) —
  environments, secrets, bindings, external checklist, rollback.
- [`AGENTS.md`](AGENTS.md) — rules for anyone (human or agent)
  changing this repo.

Identity for a copy lives in one file, `site.config.ts` (site/legal
name, contact email, community name, social links, mail from-name).
Runtime data still wins where it exists: EmDash site settings and
the community name edited in Manage override the config defaults.
Design tokens live in `src/styles/theme.css` (brand overrides) over
`src/styles/tokens.css` (defaults) — that is the one token source.

## Copy this system

Full checklist with exact values: [`docs/environment-manifest.md`](docs/environment-manifest.md) §5.
Short version, in order:

1. Clone the repo into the copy's own GitHub repo. Edit
   `site.config.ts` to the copy's identity. In the copy's own
   Cloudflare account (domain zone active, R2 activated), run
   `npm run setup:copy -- --name <slug> --domain <apex-domain>`.
   It creates or reuses the D1/R2/KV resources per environment and
   writes their names/IDs + domains into `wrangler.jsonc` — commit
   that file in the copy. (`--dry-run` prints the plan first.)
2. Create GitHub Environments `staging` and `production`; fill every
   required secret named in `.env.example` in both (values differ
   per environment, names identical; templates never copy secrets).
3. External checklist (manifest §5): one Google OAuth client per
   environment with both redirect URIs, Turnstile widget per
   hostname, Mailketing sender DNS (MX/SPF/DKIM) + Email Routing
   rule to the Worker.
4. Run the **Deploy Staging** workflow (push to `main` also deploys
   staging). It reads host/database from `wrangler.jsonc`, validates
   secrets, runs the test suite, applies the `ba_*` migration,
   deploys with secrets synced atomically, applies bootstrap data
   once EmDash tables exist (on a fresh copy it defers with a loud
   warning — rerun the workflow after step 5), and machine-verifies
   the result.
5. First admin + first owner, immediately: complete the EmDash
   setup wizard at `/_emdash/admin` before announcing the address
   (whoever reaches it first becomes admin), rerun the workflow so
   bootstrap applies, and make the owner's member sign-in the first
   one — the first member who signs in claims community ownership.
   No email or name is in code.
6. Production: run **Deploy Production** manually, then repeat the
   wizard + first-owner steps on the production hostname. Same
   workflow pattern, same system.

## Definition of green

Workflow green + parity test green + post-deploy machine
verification green + login matrix visually verified (anonymous,
owner, member, staff, subscriber, both session-mismatch directions,
sign-out both doors, reload persistence — identical list on staging
and production). A page rendering alone is never green. Full text:
manifest §7.

## Auth model

- Community members (every tier): Better Auth, one obvious Sign in
  door; signing in makes someone a member.
- Internal team / CMS admin: EmDash auth, hidden entry (footer Admin
  link). An EmDash session alone is **not** a community sign-in.
- Staff rights in Manage come from the membership role, granted by
  the owner in Manage, never from email alone. The two doors are
  fully separate: an EmDash session never signs anyone into the
  community, and vice versa.
- Sign out is separate per door.

## Plugins

- [`plugins/community`](plugins/community/README.md) — Self Dev
  Quest community (feed, classroom, calendar, members, quests,
  leaderboards, plans, Manage, MCP).
- [`plugins/payment`](plugins/payment/README.md) — generic payment
  service for any seller plugin; community is one seller. Buyer
  chooses a payment method, never a gateway.
- [`plugins/mailketing`](plugins/mailketing/README.md) —
  transactional email transport; token is plugin settings data in
  the EmDash admin, not an env secret.
- [`plugins/email-inbox`](plugins/email-inbox/README.md),
  [`plugins/connected-apps`](plugins/connected-apps/README.md) —
  supporting plugins.

Business configuration (prices, bank account, Moota, Mailketing
token, content) lives in Manage/admin per environment — it is data,
not code, and differs by design.

## Commands

```bash
npm run dev        # dev server (http://localhost:4321; add CLOUDFLARE_ENV=staging for that environment's bindings)
npm run setup:copy # one-time setup for a fresh copy (see above)
npm run typecheck  # astro check
bun test plugins/  # test suite (also the workflow gate)
npm run build      # build (SITE_ENV + CLOUDFLARE_ENV select environment)
```

Deploys happen through GitHub Actions only — never `wrangler deploy`
by hand, never secrets installed by hand in Cloudflare.
