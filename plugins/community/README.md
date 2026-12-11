# Community plugin (Self Dev Quest)

Fase 2 foundation: tiers, tabs, memberships, profiles, overrides, invite
links, email invites, visibility switch, member entry pages, and the
community shell. Feed (Fase 3), classroom (Fase 4), calendar (Fase 5), and
members/leaderboard (Fase 6) build on this.

## Architecture

- **Data layer B**: plugin-owned D1 tables named `community_*`, accessed
  through one store module (`src/store.ts`). Astro pages import the store
  server-side directly; the admin page calls plugin routes. The store
  self-creates tables (`CREATE TABLE IF NOT EXISTS`, cached promise) and
  seeds defaults idempotently. No SQL migration files.
- **Auth Option A**: native EmDash identity, no password. `/daftar` starts
  Google signup (EmDash allowlisted domains decide who can self-signup,
  landing as Subscriber); `/masuk` offers Google + magic link. The OAuth
  callback lands on `/_emdash/admin`; `src/middleware.ts` redirects
  Subscriber (role 10) HTML page loads to `/community` and never touches
  API routes.
- **Team-as-member**: staff (role >= 20) get a membership and tier like
  everyone else. `canAccess()` in `src/entitlement.ts` follows tier/level
  or a per-member override for every account; there is no staff bypass.
  Staff role only adds admin/moderation surfaces.
- **Visibility**: `public` (default) lets anyone read about + feed;
  `private` shows visitors only the community name and member count, with
  `noindex`. Joining is not controlled by visibility.
- **Invites** grant a community tier, never a CMS role. `/daftar?invite=CODE`
  stores the code in an httpOnly cookie before the Google redirect; it is
  redeemed on first authenticated community entry (existing members too).
  Email invites are bound to one address, single-use, and sent through
  `ctx.email` (Mailketing). If no email provider is configured, the invite
  is still created and the admin gets the link to send manually.

## Tables

`community_tiers`, `community_tabs`, `community_memberships`,
`community_profiles`, `community_overrides`, `community_invite_links`,
`community_settings`. Seeds: tier `free` (rank 0, default), tabs
feed/classroom/calendar/members/leaderboard, settings
`visibility=public`, `community_name=Self Dev Quest`, empty description.
All are admin-configurable data, not hardcoded rules. Audience data lives
here; Mailketing is send-only.

## Admin routes

All `POST /_emdash/api/plugins/community/<route>`, permission
`plugins:manage`, JSON body, `X-EmDash-Request: 1` header for cookie auth:
`summary`, `settings-update`, `tier-upsert`, `tab-update`, `members-list`,
`member-set-tier`, `override-grant`, `override-revoke`, `invite-create`,
`invite-revoke`, `email-invite`. Moderation routes arrive in Fase 3.

## Files

- `src/constants.ts` plain values; `src/index.ts` build-time descriptor
  (registered in `astro.config.mjs`); Worker code never imports `index.ts`.
- `src/rules.ts` types + zod schemas + pure helpers.
- `src/entitlement.ts` the one `canAccess()` check.
- `src/schema.ts` DDL + seeds. `src/store.ts` the one data-access door.
- `src/auth.ts` page context helper (membership ensure + invite redeem).
- `src/plugin.ts` routes. `src/admin.tsx` React admin page.
- Site: `src/middleware.ts`, `src/layouts/CommunityLayout.astro`,
  `src/pages/daftar.astro`, `src/pages/masuk.astro`, `src/pages/community/*`.

## Verification

```bash
bun test plugins/community/tests   # entitlement + rules unit tests
npm run typecheck
npm run build
```

Staging checks after deploy: dummy Google signup (allowlisted domain)
lands in `/community` as Free member; staff account opens both admin and
community with tier gating; invite link applies its tier; email invite
sends once Mailketing credentials are set in the dashboard; visibility
private hides content from visitors.
