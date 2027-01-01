# AGENTS.md — rules for changing this repo

This is Ilham Safari's personal website: an EmDash site (CMS on
Astro, Cloudflare Workers/D1/R2). The Self Dev Quest community
product lives in the separate `nulis-in` repo (Fase 4 split);
this repo only doors to it. Read [`README.md`](README.md) for what
the system is and how it copies/deploys, and
[`docs/environment-manifest.md`](docs/environment-manifest.md) for
environments, secrets, bindings, and the external checklist. This
file is only the working rules; it does not repeat those documents.

## Owner process (binding)

- Contract before execution: no code change, push, merge, deploy, or
  data change until a contract document listing every exact file to
  change (and why), scope, risks, and acceptance criteria was sent
  to the owner in chat and explicitly approved there. A complaint,
  screenshot, or question is audit input, never approval.
- Execution stays inside the approved file scope. A new file,
  mechanism, or scope change stops execution for a revised contract
  and fresh approval.
- The owner sets direction, standard, and quality; the agent handles
  execution end to end (development, branch, PR, merge, staging
  deploy, live verification). Production deploys only on the
  owner's explicit approval for that deploy.
- Verify from live state, not memory: before reporting PR/deploy/
  repo status, check GitHub/Cloudflare live. Merged, deployed,
  live, visually verified, and production are different states —
  report which one is actually proven. A page rendering is never
  green (definition: manifest §7).
- Secrets never enter the repo or chat. Secret names and where they
  live: manifest §2. Business tokens (Mailketing, Moota, bank) are
  plugin/Manage settings data per environment, not env secrets.
- One system per purpose: replace the old system in the same change
  and verify the deletion; dormant-but-future systems stay intact
  and isolated, not deleted as dead code.

## System rules (do not re-invent)

- Auth is EmDash CMS admin only. There is no member sign-in on
  this website; community members sign in at sdq.nulis.in.
- EmDash-first, no monkey patch: use EmDash's official surfaces
  only; custom behavior lives in our middleware/plugins with
  upgrade guard tests, so an EmDash patch update cannot break us.
- The codebase is the source of truth: schema/config declared in
  the repo, deploys via the Deploy Personal GitHub Actions
  workflow only. Manual Cloudflare config is a portability bug.
- Identity lives in `site.config.ts` only (runtime EmDash site
  settings override it). The community block there is only a
  door (name/description/hostnames), never a local system.
- Design tokens: `src/styles/theme.css` (brand overrides) over
  `src/styles/tokens.css` (defaults) is the one token source.

## EmDash working notes

- Commands: `npm run dev` (admin at
  `http://localhost:4321/_emdash/admin`), `npm run typecheck`,
  `bun test plugins/`, `npm run build`. Full list: README.
- Agent skills are in `.agents/skills/` (upstream EmDash, generic —
  do not edit): **building-emdash-site** first for site work,
  **creating-plugins** for plugin work, **emdash-cli** for CLI
  content/seeding. Load the relevant skill before EmDash work.
- EmDash docs MCP: `https://docs.emdashcms.com/mcp` (wired in
  `.mcp.json`). Verify APIs/hooks/config against live docs instead
  of training-data recall.
- All content pages are server-rendered (`output: "server"`). No
  `getStaticPaths()` for CMS content. Content is edited via the
  admin or `seed/seed.json`, not hardcoded in templates.
- Native plugins register in `astro.config.mjs` →
  `emdash({ plugins: [...] })` with descriptors from
  `plugins/<name>/src/index.ts`. Each plugin's own README states
  its contract.
- Image fields are objects (`{ src, alt }`), not strings; render
  with `<Image>` from `emdash/ui`. `entry.id` is the slug (URLs);
  `entry.data.id` is the database ULID (API calls). Taxonomy names
  in queries must match the seed's `name` field exactly.
- Key files: `astro.config.mjs` (integration + plugins),
  `wrangler.jsonc` (environments/bindings — see manifest),
  `site.config.ts` (identity), `seed/seed.json` (schema + content),
  `src/layouts/Base.astro` (site shell),
  `src/live.config.ts` (loader boilerplate — don't modify).
