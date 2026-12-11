# Community plugin

Self Dev Quest community on this site, built as vertical slices. English only.
Slug `sdq` is locked at setup (Skool pattern); name and description are editable
in the admin dashboard under Community.

Slice 1 (entry & identity): `/community/sdq`, `/community/sdq/join`,
`/community/sdq/sign-in`, Subscriber middleware redirect, minimal dashboard.
Data lives in plugin-owned D1 tables (`community`, `community_memberships`,
`community_profiles`) behind `src/store.ts`. Identity is native EmDash auth;
there is no password and no separate member account system.
