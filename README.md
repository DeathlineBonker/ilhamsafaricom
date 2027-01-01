# ilhamsafaricom

Ilham Safari's personal website — EmDash CMS (Astro + Cloudflare
Workers, D1, R2). The Self Dev Quest community product lives in
the separate `nulis-in` repo (Fase 4 repo split, 2027-01-01);
this repo only doors to it at sdq.nulis.in / sdq-dev.nulis.in.

One deployment serves dev.ilhamsafari.com + ilhamsafari.com +
www (env `personal-staging`); `personal-production` is dormant
without routes. Environments, secrets and bindings:
[`docs/environment-manifest.md`](docs/environment-manifest.md).
Working rules: [`AGENTS.md`](AGENTS.md).

Identity lives in one file, `site.config.ts`. Runtime data still
wins where it exists: EmDash site settings override the config
defaults. Design tokens live in `src/styles/theme.css` (brand
overrides) over `src/styles/tokens.css` (defaults).

## Auth model

EmDash auth is CMS admin only (footer Admin link). There is no
member sign-in on this website; community members sign in at
sdq.nulis.in.

## Plugins

- [`plugins/mailketing`](plugins/mailketing/README.md) — email
  transport (contact form + test email); token is plugin
  settings data in the EmDash admin, not an env secret.
- [`plugins/email-inbox`](plugins/email-inbox/README.md) —
  incoming mail via Cloudflare Email Routing.
- `plugins/analytics` — consent-gated measurement; empty IDs =
  fully off.

## Commands

```bash
npm run dev        # dev server (CLOUDFLARE_ENV=personal-staging for bindings)
npm run typecheck  # astro check
bun test plugins/  # test suite (also the workflow gate)
SITE_ENV=personal-staging npm run build
```

Deploys happen through the **Deploy Personal** GitHub Actions
workflow only (push to `main` or manual dispatch) — never
`wrangler deploy` by hand.
