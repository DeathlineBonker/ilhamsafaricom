# Community plugin

Self Dev Quest community on this site, built as vertical slices. English only.
Slug `sdq` is locked at setup (Skool pattern); name and description are editable
in Manage inside the community.

Slice 1 (entry & identity): `/community/sdq`, `/community/sdq/join`,
`/community/sdq/sign-in`, Subscriber middleware redirect, minimal dashboard.
Data lives in plugin-owned D1 tables (`community`, `community_memberships`,
`community_profiles`) behind `src/store.ts`. Identity is native EmDash auth;
there is no password and no separate member account system.

## Where admin lives (Admin-in-Community, Dec 2026)

Daily operations are managed inside the community, Skool pattern: staff
(role >= 20) get a **Manage** tab at `/community/sdq/manage` (the React admin
in `src/admin.tsx`, embedded as an island) plus in-place actions on each tab
(Calendar, Classroom, feed moderation, Quests, Members, Plans). The CMS
dashboard Community page is only a signpost linking to Manage. Secrets and
technical settings stay in the CMS dashboard: Mailketing token and
Payment/Moota have their own plugin pages. Plugin APIs re-check permissions
server-side on every call; hiding UI is never the security boundary.
