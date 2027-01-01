# Environment manifest — personal website

Fase 4 repo split (2027-01-01): this repo is ilhamsafari.com
only. The community product (sdq.nulis.in / sdq-dev.nulis.in)
deploys from the `nulis-in` repo; nothing here touches it.

## Environments (`wrangler.jsonc`)

| Env | Worker | Routes | D1 |
|---|---|---|---|
| `personal-staging` | `ilhamsafari-personal-staging` | dev.ilhamsafari.com, ilhamsafari.com, www.ilhamsafari.com | `ilhamsafari-personal-staging` |
| `personal-production` | `ilhamsafari-personal-production` | none (dormant) | `ilhamsafari-personal-production` |

One deployment serves dev + apex + www (Henry 2026-12-28:
personal staging/production separation sacrificed). Vars per
env: `DEPLOYMENT=personal`, `BETTER_AUTH_URL` (canonical origin
read by `astro.config.mjs` via `SITE_ENV`; unknown `SITE_ENV`
fails the build). Bindings per env: `DB` (D1), `MEDIA` (R2),
`SESSION` + `SEARCH_CACHE_KV` (KV), `EMDASH_ROOMS` (Durable
Object), cron `* * * * *`, ratelimits, cache, observability.
Env blocks do not inherit `durable_objects`/`exports`/`triggers`,
so each env repeats them.

## Secrets

GitHub Environment `personal-staging`, names in `.env.example`:
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
`EMDASH_AUTH_SECRET`, `EMDASH_ENCRYPTION_KEY`,
`EMDASH_PREVIEW_SECRET`, `EMDASH_OAUTH_GOOGLE_CLIENT_ID`,
`EMDASH_OAUTH_GOOGLE_CLIENT_SECRET`, `TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY`. Missing/empty fails the Deploy Personal
workflow before deploy; values sync to the Worker atomically
with the deploy. Changing `EMDASH_ENCRYPTION_KEY` makes stored
plugin secrets unreadable.

Mailketing's API token and analytics IDs are plugin settings
data in the EmDash admin, not env secrets. Empty analytics IDs
= analytics fully off. Contact form sends only once the
Mailketing token/from are filled in the personal admin.

## Deploy + green

Push to `main` or manual dispatch runs **Deploy Personal**:
smoke (Playwright + axe, local preview) → `bun test plugins/` →
typecheck + build (`SITE_ENV=personal-staging`) → deploy →
machine verification (apex + dev surfaces 200, /id, admin login,
legacy `/community/sdq` 301 to sdq.nulis.in, title/manifest
brand, community door link). Green = workflow green including
that verification; visual proof is a screenshot in Henry's
Chrome. Rollback = redeploy the previous main commit through
the same workflow.
