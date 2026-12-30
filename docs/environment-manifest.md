# Environment manifest — the codebase declares the whole system

Staging and production are the **same system**. The only allowed
differences are listed in §4. Anything else differing is a deploy
failure, enforced by `plugins/community/tests/environment-parity.test.ts`
and by both deploy workflows (identical pattern, only the target
environment differs).

Copying this system = clone the repo, do the manual checklist in
§5 exactly once per copy (accounts, domain, external credentials —
things no workflow can invent), run `npm run setup:copy` once
(creates the Cloudflare resources and writes their names/IDs +
domains into `wrangler.jsonc`), fill the GitHub Environment secrets
(§2, names in `.env.example`), then let GitHub Actions do
everything else (§5, "Automatic"). No dashboard step beyond §5 is
part of the system, and nothing in §5's automatic list is ever
done by hand.

## 1. Vars (declared in `wrangler.jsonc`, same keys every environment)

| Var | Staging | Production |
|---|---|---|
| `MEMBER_AUTH_ENABLED` | `"1"` | `"1"` |
| `BETTER_AUTH_URL` | `https://sdq-dev.nulis.in` | `https://sdq.nulis.in` |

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

| Secret | Used by | Where the value comes from (manual, §5) |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | workflow deploy + D1 migration | Created in the copy's Cloudflare account (API token with Workers/D1/R2/KV edit on that account); same token may serve both environments |
| `CLOUDFLARE_ACCOUNT_ID` | workflow deploy + D1 migration | The copy's Cloudflare account ID (not a secret value, stored here for one sync path) |
| `EMDASH_AUTH_SECRET` | EmDash staff auth | Generate random ≥32 chars, unique per environment |
| `EMDASH_ENCRYPTION_KEY` | EmDash encryption of plugin secret settings | Generate random ≥32 chars, unique per environment; changing it later makes stored plugin secrets unreadable — keep it with backups |
| `EMDASH_PREVIEW_SECRET` | EmDash preview | Generate random ≥32 chars, unique per environment |
| `EMDASH_OAUTH_GOOGLE_CLIENT_ID` | Google sign-in, both doors (EmDash admin + Better Auth member) | Google OAuth client for this environment's hostname (§5.4) |
| `EMDASH_OAUTH_GOOGLE_CLIENT_SECRET` | Google sign-in, both doors | Same Google OAuth client |
| `BETTER_AUTH_SECRET` | Better Auth member sessions | Generate random ≥32 chars, unique per environment; rotating it logs out every member session in that environment |
| `TURNSTILE_SITE_KEY` | Turnstile widget (public value, stored as secret for one sync path) | Turnstile widget for this environment's hostname (§5.5) |
| `TURNSTILE_SECRET_KEY` | Turnstile server verify (magic link + join) | Same Turnstile widget |
| `COMMUNITY_HASH_SECRET` | Pepper for ban-evasion email/IP hashes | Generate random ≥32 chars, unique per environment; rotating it orphans old ban-evasion hashes (bans themselves still apply) |

One name per function. There are no fallback names: no
`MEMBER_GOOGLE_*`, no `EMDASH_TURNSTILE_*`, no second name for any of them.
Mailketing's API token is plugin settings data entered once in the
EmDash admin (Mailketing plugin), not an env secret — it is business
configuration, like prices and bank accounts.

## 3. Bindings (declared in `wrangler.jsonc`, same shape every environment)

`DB` (D1), `MEDIA` (R2), `SESSION` + `MCP_SSO_KV` + `SEARCH_CACHE_KV` + `OAUTH_KV`
(KV; OAUTH_KV holds community MCP OAuth grants, one namespace per
environment so staging tokens never work in production), `EMDASH_ROOMS` (Durable Object + exports), cron `* * * * *`,
ratelimits `RL_WRITE/RL_LIKE/RL_UPLOAD/RL_SEARCH/RL_JOIN/
RL_CHECK_ORDER/RL_CREATE_ORDER/RL_WEBHOOK/RL_ANALYTICS`, cache,
observability. Community MCP: agents connect to
`<BETTER_AUTH_URL>/api/community/mcp` (that exact URL is the OAuth
resource/audience), sign in with Better Auth, approve consent;
revoke in Profile → Connect your AI. No personal tokens. Pintu MCP/OAuth pola resmi Cloudflare apa adanya (2026-12-28): tanpa normalisasi payload client; bukti connect = grant lahir di OAUTH_KV + profil terbaca + log token 200, staging dan production sama persis. Register+authorize saja bukan bukti.
Env blocks do not inherit `durable_objects`/`exports`/`triggers`, so
each environment declares them explicitly — the parity test compares
the two blocks key by key.

Database schema: community schema migrates automatically from code;
Better Auth `ba_*` tables come from
`migrations/0001_member_auth_ba_tables.sql`, applied idempotently by
the workflow to the target D1 before deploy.

## 4. Allowed staging ↔ production differences (complete list)

- Worker name (`ilhamsafaricom-staging` / `ilhamsafaricom-production`)
- Custom domain routes: staging declares the community hostname
  `sdq-dev.nulis.in` first (canonical staging origin) plus
  `dev.ilhamsafari.com` (website staging, alive during the
  transition); production declares the community hostname
  `sdq.nulis.in` first (canonical production origin, Fase 2B)
  plus `ilhamsafari.com` (website, alive during the transition;
  its `/community/sdq/*` 301s to the community hostname) and the
  `www.ilhamsafari.com` alias route, which exists only so the
  Worker 301-redirects it to the apex (`src/worker.ts`). Pola baku
  client (Henry 2026-12-27): production `<nama>.nulis.in` or a
  custom domain, staging `<nama>-dev.nulis.in`, two deployments
  per client. Google OAuth client per environment (one GCP
  project per community): staging client redirect URIs on
  `sdq-dev.nulis.in`, production client on `sdq.nulis.in`
  (member `https://sdq.nulis.in/api/auth/callback/google`, admin
  `https://sdq.nulis.in/_emdash/api/auth/oauth/google/callback`
  plus the website-host admin callback while both doors share
  one deployment); consent homepage/privacy/terms on
  `https://sdq.nulis.in`, `/privacy`, `/terms`, sender/support
  `team@sdq.nulis.in`, broadcast `news@sdq.nulis.in`.
- `BETTER_AUTH_URL` hostname (follows the route, §1)
- Resource names/IDs: D1 database, R2 bucket, KV namespace IDs
- Ratelimit namespace IDs (counters must never be shared between
  environments, or with another copy in the same account)
- Secret **values** (names identical, §2)


## 5. Manual setup — the complete list, in order

Everything not listed here is automatic (see "Automatic" below).
Manual means only: not done by the GitHub Actions workflow. It
does **not** mean the owner clicks through it. The operator is
Muse, working through the owner's Chrome extension (accounts
already logged in there) and connected connectors, after the
owner approves the setup. Muse executes this checklist in
order, once per copy (per environment where stated), and
verifies each step with screenshot or data before calling it
done. The human owner is needed only for what is theirs alone:
account and domain ownership, billing/payment, login and
verification (password, 2FA, passkey, consent screens), and
business decisions (step 12, branding). If an account is not
logged in or access is missing, Muse stops and asks the owner
to log in or approve — never invents a workaround or dashboard
configuration outside this checklist. Secret **values** are
generated and entered directly into the GitHub Environment form;
they are never committed and never appear in chat, logs, files
or screenshots — only secret names are reported. Production is
separate: deploying it needs the owner's approval for that
deploy, never inferred from a staging approval; Muse may click
**Deploy Production** only after that approval. Order matters:
domain first, because OAuth and Turnstile bind to the final
hostname.

1. **Accounts + repo**: a GitHub repo for the copy (clone/template
   of this codebase) and a Cloudflare account owned by the copy.
   Edit `site.config.ts` to the copy's identity (name, domain,
   contact/from email, community name, social links) and commit.
2. **Domain + R2 in Cloudflare**: add the apex domain as a zone in
   that account, point the registrar nameservers at Cloudflare,
   wait until the zone is active. Activate R2 on the account
   (subscription checkout; free tier is fine). No DNS records for
   the site itself are created by hand — the deploy registers the
   custom-domain routes, their DNS records and certificates, and
   the `www` -> apex redirect is code (`src/worker.ts`).
   **Always Use HTTPS**: turn it ON for the deployment zone
   (Cloudflare dashboard SSL/TLS -> Edge Certificates, or API
   `PATCH /zones/<id>/settings/always_use_https` value `on`), so
   typing the bare hostname never lands on http. One zone setting
   covers every subdomain deployment. Verify
   `curl -I http://<hostname>` answers 301 to https. Add HSTS
   only later, gradually, after Always Use HTTPS is proven —
   HSTS locks browsers to https and cannot be pulled back fast.
3. **One-time resource setup**: locally, logged in to the copy's
   Cloudflare account (`npx wrangler login`), run
   `npm run setup:copy -- --name <slug> --domain <apex-domain>`
   (`--dry-run` prints the plan first; staging hostname defaults
   to `dev.<apex>`, override with `--staging-domain`). It creates
   or reuses by name, per environment: D1 database, R2 bucket,
   SESSION/MCP_SSO_KV/SEARCH_CACHE_KV/OAUTH_KV namespaces; writes worker
   names, resource IDs, routes and `BETTER_AUTH_URL` into
   `wrangler.jsonc`; keeps ratelimit namespaces disjoint between
   environments. Commit the rewritten `wrangler.jsonc`. Idempotent:
   rerunning reuses, never duplicates.
4. **Google OAuth — template provision GCP per client.** One GCP
   project per community, created in the client's own Google
   account (never a shared product project, never the operator's
   account — consent branding is per GCP project, so a shared
   project shows the wrong name+logo on every client's login, and
   the client must own their login identity). Fill in per client:
   `<community-name>`, `<production-hostname>`,
   `<staging-hostname>`, `<authorized-domain>` (the registrable
   domain the client owns). In order:

   a. **Legal pages live first.** Homepage, privacy and terms must
      already be reachable on the client's production domain
      before they are entered in GCP — Google checks them during
      branding verification:
      `https://<production-hostname>`,
      `https://<production-hostname>/privacy`,
      `https://<production-hostname>/terms`.
   b. **Branding (Google Auth Platform).** App name =
      `<community-name>` exactly as members know it; logo = the
      community logo from the client's own brand assets (square
      PNG, the same mark as the site favicon/manifest, not a
      product logo); support email and developer contact =
      `team@<production-hostname>` (replyable, §5.7); homepage/
      privacy/terms as in (a); authorized domain =
      `<authorized-domain>`.
   c. **Authorized domain + Search Console.** The same Google
      account that owns the GCP project verifies
      `<authorized-domain>` as a Search Console domain property.
      Without this, branding verification cannot complete and the
      consent screen shows only the domain, never name+logo — no
      code change can fix that; Google decides what consent shows.
   d. **Warning — subdomain pattern.** A client on
      `<nama>.nulis.in` cannot verify the product domain
      `nulis.in` in Search Console from their own account, because
      it is not their domain. Their consent screen will keep
      showing `nulis.in` instead of their community name+logo.
      The clean path to own-name consent is a custom domain the
      client owns and can verify. Decide this with the client
      before selling the subdomain pattern; never promise
      own-name consent on a product subdomain.
   e. **Two OAuth Web clients in that one project**, one per
      environment: staging client for `<staging-hostname>`,
      production client for `<production-hostname>`, each with
      authorized redirect URIs exactly
      - `<BETTER_AUTH_URL>/_emdash/api/auth/oauth/google/callback`
      - `<BETTER_AUTH_URL>/api/auth/callback/google`

      (that environment's own `BETTER_AUTH_URL`, §1). Staging and
      production never share a client.
   f. **Secrets straight into GitHub Environments.** Each client
      ID + secret goes directly from the GCP dialog into that
      environment's GitHub Environment secrets (§2) in the same
      session — staging values only in `staging`, production
      values only in `production`. A secret dialog is shown once;
      values never pass through chat, repo, logs or screenshots,
      only secret names are reported.
   g. **Publish + verify branding.** While the app is in Testing,
      only listed test users can sign in — add the owner/test
      accounts first and prove sign-in with them. Then, before
      general members sign in: publish the app out of Testing,
      run Verify branding, then Publish branding. All three, in
      that order; publishing alone does not put name+logo on the
      consent screen.
   h. **Proof.** Screenshot the Google consent screen in the
      owner's Chrome: it must show `<community-name>` + logo, not
      just the domain. Until that screenshot exists this step is
      not done, however green the deploy is.

5. **Turnstile widget, one per hostname**: the widget's allowed
   hostnames must include BOTH community hostnames
   (`<nama>-dev.<domain>` staging and the production hostname)
   plus the website hostnames while they share a deployment; a
   missing hostname kills the magic-link widget silently
   ("Unable to connect to website") while Google login still
   works, so prove magic-link send+sign-in per hostname. Create
   in the copy's Cloudflare account; site key + secret key go
   into that environment's GitHub Environment (§2).
6. **GitHub Environments + secrets**: create Environments named
   exactly `staging` and `production` in the copy's repo and fill
   every §2 secret in both (`.env.example` is the name list;
   values differ per environment except the Cloudflare token/
   account pair, which may be shared). Generated secrets: random
   ≥32 chars, unique per environment. Template repos never copy
   secrets or environments, so this step is always manual.
   Production environment protection rules (required reviewers)
   are the owner's choice.
7. **Email — replyable senders, never noreply**: Mailketing has
   no reply-to, so replies land on the From address itself; both
   senders are real routed inboxes on the community production
   hostname, the same addresses in staging and production:
   `team@<production-hostname>` for transactional mail and the
   Google consent support email, `news@<production-hostname>`
   for the plan recap + broadcast (their reputation must never
   drag magic links). Declared in `site.config.ts`
   (`mailFromEmail`, `community.supportEmail`,
   `community.broadcastEmail`). Mailketing account for the copy;
   verify the sender domain in Mailketing and add the
   SPF/DKIM/DMARC records it gives you to the Cloudflare zone.
   Enable Cloudflare Email Routing for the community subdomain
   and route `team@`/`news@` to the owner's monitored inbox
   (subdomain routing is literal per address; a zone allows at
   most 30 routed domains/subdomains — client custom domains use
   their own zone). Prove SPF/DKIM/DMARC pass and a member reply
   arriving. The Mailketing API token is **not** an env secret:
   after step 9, enter it once per environment in the EmDash
   admin (Mailketing plugin settings), with the verified
   from-address (`team@...`) — a saved setting overrides the
   `site.config.ts` default, so keep them aligned.
8. **First deploy, staging**: push to `main` (or run **Deploy
   Staging** manually). The workflow does everything in
   "Automatic" below. On a fresh database the bootstrap step
   defers with a loud warning — that is expected, not a failure.
9. **First EmDash admin, immediately after first deploy**: open
   `<BETTER_AUTH_URL>/_emdash/admin` and complete the setup wizard
   (passkey is bound to the hostname) before announcing the
   address. Whoever reaches the wizard first becomes admin; there
   is no email in code to claim it instead. Then rerun the
   workflow so the deferred bootstrap (§6) applies, and enter the
   Mailketing token (step 7).
10. **First community owner**: a fresh deployment has no community
    owner. The first member who signs in (Better Auth) claims
    ownership; after that, owner moves only by transfer in
    Manage. Make sure the first sign-in is the owner, before going
    public. Team roles are granted by the owner in Manage →
    Members. No email/name in code.
11. **Production**: run **Deploy Production** manually
    (workflow_dispatch — production never deploys on push), then
    repeat steps 9–10 on the production hostname. Same workflow
    pattern, same system, its own secrets/OAuth/Turnstile from
    steps 4–6.
12. **Business configuration** (owner's data, not setup): prices,
    plans/benefits, bank account, Moota token, content — entered
    in Manage/admin per environment. The system runs without
    them; selling does not.

Existing environments: if a required secret exists only on the
Worker (installed by hand before this manifest), the workflow
fails naming it — the value cannot be read back out of
Cloudflare. Either enter the original value into the GitHub
Environment, or rotate that secret in that environment knowing
the §2 consequences (staging rotation is cheap; production
rotation logs out members and orphans hashes, so prefer entering
the original values there).

### Automatic — GitHub Actions does this, never by hand

Both workflows (Deploy Staging on push to `main`, Deploy
Production manual) run the identical pattern; only the target
environment differs:

- Read host/database/origin/team domain from `wrangler.jsonc`
  (never hardcoded in the workflow).
- Validate every §2 secret exists in the GitHub Environment;
  missing/empty fails **before** deploy, naming the secret.
- Run the test suite, typecheck, and build for that environment.
- Apply the Better Auth `ba_*` migration (0001) to the target D1,
  idempotently, and verify the 5 tables. Community schema
  migrates automatically from code on first run.
- Deploy the Worker with all secrets synced atomically
  (`--secrets-file`); bindings, cron, ratelimits, Durable Object,
  cache and observability come from `wrangler.jsonc` (§3);
  custom-domain routes register their DNS + certificates;
  `www` 301-redirects to apex in code.
- Apply bootstrap data (0002) once the EmDash tables exist;
  defer loudly with rerun instructions on a fresh copy (§6).
- Machine-verify the deployed system: auth endpoint, key
  surfaces, Turnstile widget present, secret names on the Worker.
  Failing verification is a red workflow, never called green (§7).

Also automatic, outside the workflows: `setup:copy` resource
creation (step 3, once per copy) and everything the running
system does itself (sessions, queues, cron, notifications,
payment expiry). If a step is not in §5.1–§5.12, it is not a
manual step; needing one is a portability bug to fix in code.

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


## Analytics (optional, owner-configured)

Analytics ships off. In Manage → Settings → Analytics (owner only),
fill provider IDs/tokens (GA4, Meta, TikTok, Google Ads, or GTM —
Direct XOR GTM). Secrets are encrypted at rest and never shown again.
Staging stays isolated: third parties stay off there unless Meta/
TikTok test event codes or staging-specific IDs are filled. Verify
domain ownership in Meta/TikTok/Google before relying on attribution,
send test events, and have the privacy policy legally reviewed for
your jurisdiction before production activation.

## 9. Deployment pribadi staging (Fase 2C-2, 2026-12-28)

Website pribadi staging punya rumah sendiri, EmDash CMS saja
tanpa platform komunitas. SDQ staging/production tidak disentuh,
data SDQ tidak di-reset.

- Worker `ilhamsafari-personal-staging`, hostname staging
  pribadi satu-satunya `dev.ilhamsafari.com` (cutover
  2026-12-28, hostname sementara dihapus).
- D1 `ilhamsafari-personal-staging`
  (`8039884c-fc35-4d4a-a844-e84b8cc7a49f`), R2
  `ilhamsafari-personal-staging-media`, KV SESSION
  `48baf87905b3420d95211b672426c241`, SEARCH_CACHE_KV
  `aefa5b1253974d74bc9a4c0636873d25`.
- GitHub Environment `personal-staging` (id 32343713687).
  Secret names: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID,
  EMDASH_AUTH_SECRET, EMDASH_ENCRYPTION_KEY,
  EMDASH_PREVIEW_SECRET, EMDASH_OAUTH_GOOGLE_CLIENT_ID,
  EMDASH_OAUTH_GOOGLE_CLIENT_SECRET (client Google pribadi lama,
  bukan proyek Self Dev Quest), TURNSTILE_SITE_KEY,
  TURNSTILE_SECRET_KEY. Dipasang langsung lewat Chrome owner ke
  environment secret, tidak lewat chat.
- Build: `SITE_ENV=personal-staging`, deploy
  `wrangler deploy --env personal-staging`. Plugin komunitas,
  payment, analytics, mailketing, connected-apps tidak dimuat;
  email-inbox tetap. Route komunitas/member/payment/MCP 404.

## 10. Deployment pribadi production (Fase 2C-3, 2026-12-28)

Website pribadi production rumah sendiri, EmDash CMS saja.
SDQ production tetap Worker/D1 sekarang, data 20 member aktif
tidak disentuh/di-reset.

- Worker `ilhamsafari-personal-production`, hostname
  `ilhamsafari.com` + `www.ilhamsafari.com` (www 301 apex).
  Tanpa subdomain baru.
- D1 `ilhamsafari-personal-production`
  (`a076cdad-4eca-4c92-9d51-6a9a3e4fad82`), R2
  `ilhamsafari-personal-production-media`, KV SESSION
  `c53ce688e38b4579a3a9cca4f89c1701`, SEARCH_CACHE_KV
  `670fbf199b024488b65deb2b4966e4ba`.
- GitHub Environment `personal-production` (id 32353117212).
  Secret names sama personal-staging; OAuth client Google
  pribadi production lama, redirect apex
  `/_emdash/api/auth/oauth/google/callback`; Turnstile widget
  production izinkan ilhamsafari.com. Dipasang langsung lewat
  Chrome owner, tidak lewat chat.
- Build `SITE_ENV=personal-production`, deploy job
  deploy-personal di Deploy Production. Legacy
  `/community/sdq/*` 301 ke sdq.nulis.in query utuh; route
  komunitas/member/payment/MCP lain 404.

- Icon/logo komunitas wajib varian kontras terbaca di 32px, bukan varian sewarna background.
