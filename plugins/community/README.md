# Community plugin

The community on this site (default name/description from
`site.config.ts`, editable in Manage; the slug `sdq` is a system
identity — changing it is a migration, not a rename). Feed,
classroom, calendar, members, quests, leaderboards, plans, Manage,
and a member MCP surface, built as vertical slices behind
`src/store.ts` on plugin-owned D1 tables; the community schema
migrates automatically from code.

## Auth: Better Auth, separate from EmDash

Members sign in through one obvious Sign in door
(`/community/sdq/sign-in`) backed by Better Auth; signing in makes
someone a member, with no second join confirmation. EmDash auth is
the CMS-admin door only — an EmDash session never signs anyone into
the community, and a member session never grants CMS access. Staff
rights come from the membership role, granted by the owner in
Manage, never from email alone. On a fresh copy the first member
who signs in claims ownership; after that, ownership moves only by
transfer in Manage. Sign out is separate per door.

## Where admin lives (Manage, inside the community)

Daily operations are managed inside the community, Skool pattern:
staff get a **Manage** tab at `/community/sdq/manage` (the React
admin in `src/admin.tsx`, embedded as an island) plus in-place
actions on each tab (Calendar, Classroom, feed moderation, Quests,
Members, Plans). Capabilities are role-based
(`src/capability.ts`: owner/admin/editor/staff/moderator/member);
plugin APIs re-check permissions server-side on every call — hiding
UI is never the security boundary. The CMS dashboard Community page
is only a signpost linking to Manage. Secrets and technical
settings stay in the CMS dashboard: Mailketing token and
Payment/Moota have their own plugin pages.

Environment/secrets contract: `docs/environment-manifest.md` at
the repo root. Repo-wide rules: `AGENTS.md`.
