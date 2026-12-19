# Environment manifest — the codebase declares the whole system

Staging and production are the **same system**. The only allowed
differences are listed in §4. Anything else differing is a deploy
failure, enforced by `plugins/community/tests/environment-parity.test.ts`
and by both deploy workflows (identical pattern, only the target
environment differs).

Copying this system = clone the repo, create the Cloudflare resources,
fill the GitHub Environment secrets (§2), run the external checklist
(§5), run the workflow. No dashboard step is part of the system.

## 1. Vars (declared in `wrangler.jsonc`, same keys every environment)

| Var | Staging | Production |
|---|---|---|
| `MEMBER_AUTH_ENABLED` | `"1"` | `"1"` |
| `BETTER_AUTH_URL` | `https://dev.ilhamsafari.com` | `https://ilhamsafari.com` |

`BETTER_AUTH_URL` must equal `https://` + the environment's custom
domain route in the same file. The parity test checks this, so the
hostname is declared once per environment and verified, never typed
in a second place.

## 2. Secrets (values in GitHub Environment secrets, synced by workflow)

Required in **both** GitHub Environments (`staging`, `production`).
A missing/empty required secret fails the workflow **before** deploy.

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
- Secret **values** (names identical, §2)


## 5. External checklist (outside the codebase, exact values)

Per environment, once, when copying the system:

1. **Cloudflare zone + DNS**: the custom domain's zone exists in the
   account. Everything else is declarative in `wrangler.jsonc`:
   the apex route, the production `www` alias route (the deploy
   registers its DNS record + certificate), and the www -> apex 301
   in `src/worker.ts`. No manual DNS record or Redirect Rule.
2. **Google OAuth client** (one per environment): authorized redirect
   URIs exactly
   - `<BETTER_AUTH_URL>/_emdash/api/auth/oauth/google/callback`
   - `<BETTER_AUTH_URL>/api/auth/callback/google`
3. **Turnstile widget**: hostname = the environment's custom domain;
   site key + secret key go into the GitHub Environment (§2).
4. **GitHub Environments** `staging` and `production` exist with every
   §2 secret filled. Production environment protection rules are the
   owner's choice.
5. **First owner**: a fresh deployment has no community owner. The
   first member who signs in (Better Auth) claims ownership; after
   that, owner moves only by transfer in Manage. Team roles are
   granted by the owner in Manage → Members. No email/name in code.

## 6. Bootstrap data (declared, idempotent, applied by workflow)

`migrations/0002_bootstrap_system_data.sql` states the correct
starting data and is applied by the workflow after the `ba_*`
migration: public email domains cannot self-register into EmDash
(`allowed_domains` public rows disabled — EmDash is team/CMS only,
members use Better Auth), and the `site:staging` option matches the
environment (the workflow substitutes the value; production never
shows a Staging badge).

## 7. Definition of green

Workflow green **and** parity test green **and** post-deploy machine
verification green **and** the login matrix visually verified in the
owner's Chrome (anonymous, owner, member, staff, subscriber, both
session-mismatch directions, sign-out both doors,
reload persistence — identical list on staging and production).
A page rendering is never, by itself, green.
