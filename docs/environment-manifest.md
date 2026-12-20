# Environment manifest — the codebase declares the whole system

Staging and production are the **same system**. The only allowed
differences are listed in §4. Anything else differing is a deploy
failure, enforced by `plugins/community/tests/environment-parity.test.ts`
and by both deploy workflows (identical pattern, only the target
environment differs).

Copying this system = clone the repo, run `npm run setup:copy`
(creates the Cloudflare resources and writes their names/IDs +
domains into `wrangler.jsonc`), fill the GitHub Environment secrets
(§2, names in `.env.example`), run the external checklist (§5), run
the workflow. No dashboard step beyond §5 is part of the system.

## 1. Vars (declared in `wrangler.jsonc`, same keys every environment)

| Var | Staging | Production |
|---|---|---|
| `MEMBER_AUTH_ENABLED` | `"1"` | `"1"` |
| `BETTER_AUTH_URL` | `https://dev.ilhamsafari.com` | `https://ilhamsafari.com` |

`BETTER_AUTH_URL` must equal `https://` + the environment's custom
domain route in the same file. The parity test checks this, so the
hostname is declared once per environment and verified, never typed
in a second place: the deploy workflows read host/database/origin
from `wrangler.jsonc`, and `astro.config.mjs` reads `siteUrl` from
the same `BETTER_AUTH_URL` (unknown `SITE_ENV` fails the build).
The top level of `wrangler.jsonc` is shared runtime shape only;
each `env.*` block owns everything environment-specific.

## 2. Secrets (values in GitHub Environment secrets, synced by workflow)

Required in **both** GitHub Environments (`staging`, `production`;
names listed in `.env.example`). A missing/empty required secret
fails the workflow **before** deploy — a secret that only exists on
the Worker does not satisfy this; the GitHub Environment is the one
declared source. Template repos do not copy secrets or
environments, so filling them is always a manual step per copy.

| Secret | Used by |
|---|---|
| `CLOUDFLARE_API_TOKEN` | workflow deploy + D1 migration |
| `CLOUDFLARE_ACCOUNT_ID` | workflow deploy + D1 migration |
| `EMDASH_AUTH_SECRET` | EmDash staff auth |
| `EMDASH_ENCRYPTION_KEY` | EmDash encryption |
| `EMDASH_PREVIEW_SECRET` | EmDash preview |
| `EMDASH_OAUTH_GOOGLE_CLIENT_ID` | Google sign-in, both doors (EmDash admin + Better Auth member) |
| `EMDASH_OAUTH_GOOGLE_CLIENT_SECRET` | Google sign-in, both doors |
| `BETTER_AUTH_SECRET` | Better Auth member sessions (≥32 chars, unique per environment) |
| `TURNSTILE_SITE_KEY` | Turnstile widget (public value, stored as secret for one sync path) |
| `TURNSTILE_SECRET_KEY` | Turnstile server verify (magic link + join) |
| `COMMUNITY_HASH_SECRET` | Pepper for ban-evasion email/IP hashes (unique per environment) |

One name per function. There are no fallback names: no
`MEMBER_GOOGLE_*`, no `EMDASH_TURNSTILE_*`, no second name for any of them.
Mailketing's API token is plugin settings data entered once in the
EmDash admin (Mailketing plugin), not an env secret — it is business
configuration, like prices and bank accounts.

## 3. Bindings (declared in `wrangler.jsonc`, same shape every environment)

`DB` (D1), `MEDIA` (R2), `SESSION` + `MCP_SSO_KV` + `SEARCH_CACHE_KV`
(KV), `EMDASH_ROOMS` (Durable Object + exports), cron `* * * * *`,
ratelimits `RL_WRITE/RL_LIKE/RL_UPLOAD/RL_SEARCH/RL_JOIN/
RL_CHECK_ORDER/RL_CREATE_ORDER/RL_WEBHOOK`, cache, observability.
Env blocks do not inherit `durable_objects`/`exports`/`triggers`, so
each environment declares them explicitly — the parity test compares
the two blocks key by key.

Database schema: community schema migrates automatically from code;
Better Auth `ba_*` tables come from
`migrations/0001_member_auth_ba_tables.sql`, applied idempotently by
the workflow to the target D1 before deploy.

## 4. Allowed staging ↔ production differences (complete list)

- Worker name (`ilhamsafaricom-staging` / `ilhamsafaricom-production`)
- Custom domain route (`dev.ilhamsafari.com` / `ilhamsafari.com`);
  production additionally declares the `www.ilhamsafari.com` alias
  route, which exists only so the Worker 301-redirects it to the
  apex (`src/worker.ts`). Staging has no www alias.
- `BETTER_AUTH_URL` hostname (follows the route, §1)
- Resource names/IDs: D1 database, R2 bucket, KV namespace IDs
- Ratelimit namespace IDs (counters must never be shared between
  environments, or with another copy in the same account)
- Secret **values** (names identical, §2)


## 5. External checklist (outside the codebase, exact values)

Per copy, once, in this order — domain first, because OAuth and
Turnstile bind to the final hostname:

1. **Setup script**: `npm run setup:copy -- --name <slug> --domain
   <apex-domain>` in the copy's own Cloudflare account. It creates
   or reuses (by name, idempotent) D1/R2/KV per environment, writes
   names/IDs/routes/`BETTER_AUTH_URL` into `wrangler.jsonc`, keeps
   ratelimit namespaces disjoint, and prints this checklist.
   `--dry-run` prints the plan without creating or writing.
2. **Cloudflare account + zone + R2**: the custom domain's zone
   exists in the account and nameservers point at Cloudflare; R2 is
   activated (subscription checkout, free tier is fine) before the
   setup script creates buckets. Everything else is declarative in
   `wrangler.jsonc`: the apex route, the production `www` alias
   route (the deploy registers its DNS record + certificate), and
   the www -> apex 301 in `src/worker.ts`. No manual DNS record or
   Redirect Rule for the site itself.
3. **Google OAuth client** (one per environment): authorized redirect
   URIs exactly
   - `<BETTER_AUTH_URL>/_emdash/api/auth/oauth/google/callback`
   - `<BETTER_AUTH_URL>/api/auth/callback/google`
4. **Turnstile widget**: hostname = the environment's custom domain;
   site key + secret key go into the GitHub Environment (§2).
5. **GitHub Environments** `staging` and `production` exist with every
   §2 secret filled (`.env.example` is the name list). Production
   environment protection rules are the owner's choice.
6. **Email**: Mailketing sender domain verified (MX/SPF/DKIM records
   at the DNS provider) and an Email Routing rule sending the inbox
   address to this Worker. Mailketing token itself is plugin
   settings data (§2), entered in the EmDash admin.
7. **First EmDash admin — immediately after first deploy**: open
   `<BETTER_AUTH_URL>/_emdash/admin` and complete the setup wizard
   (passkey is bound to the hostname) before announcing the address.
   Whoever reaches the wizard first becomes admin; there is no
   email in code to claim it instead. Then rerun the workflow so
   the deferred bootstrap (§6) applies.
8. **First community owner**: a fresh deployment has no community
   owner. The first member who signs in (Better Auth) claims
   ownership; after that, owner moves only by transfer in Manage.
   Team roles are granted by the owner in Manage → Members. No
   email/name in code. Make sure the first sign-in is the owner,
   before going public.

## 6. Bootstrap data (declared, idempotent, applied by workflow)

`migrations/0002_bootstrap_system_data.sql` states the correct
starting data and is applied by the workflow **after deploy**, only
once every table it touches exists (`allowed_domains`, `options`,
`_emdash_collections`, `community`): public email domains cannot
self-register into EmDash (`allowed_domains` public rows disabled —
EmDash is team/CMS only, members use Better Auth), and the
`site:staging` option matches the environment (the workflow
substitutes the value; production never shows a Staging badge).
On a fresh copy those tables are born at first run / setup wizard,
so the first workflow run defers 0002 with a loud warning instead
of dying on an empty database; rerunning the workflow after the
wizard (§5.7) applies it. The `ba_*` migration (0001) is safe on an
empty database and always runs before deploy.

## 7. Definition of green

Workflow green **and** parity test green **and** post-deploy machine
verification green **and** the login matrix visually verified in the
owner's Chrome (anonymous, owner, member, staff, subscriber, both
session-mismatch directions, sign-out both doors,
reload persistence — identical list on staging and production).
A page rendering is never, by itself, green.

## 8. Rollback note (secret sync)

`wrangler secret bulk` edits the latest Worker version. If an
environment was rolled back, the latest version is not the deployed
one and Cloudflare rejects the secret edit, so the deploy workflow
fails before `wrangler deploy` runs and no new code ever lands.

Recovery: deploy/promote the latest version first, then rerun the
workflow so secret sync passes and the new code uploads. The
environment may serve the rolled-back-away version briefly during
recovery.
