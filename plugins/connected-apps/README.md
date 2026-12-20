# Connected apps

Admin-only management for OAuth and MCP connections to this EmDash site. Each connection can be
inspected, renamed, or revoked; admins can also revoke every connection belonging to an app.

## Enablement

`connectedAppsDescriptor` is registered in `astro.config.mjs`. Its EmDash admin page is **Connected
apps** (`/_emdash/admin/plugins/connected-apps/connections`); removing the descriptor removes this
page. The page uses the same-origin, admin-only endpoint at `/api/connected-apps`
(`src/pages/api/connected-apps.ts`).

## Data and safeguards

- Connection rows are derived from EmDash OAuth token/client tables and user records.
- The API returns only a short connection identifier, never the full token hash.
- Revoke removes the connection's access-token rows and refresh-token row; it does not delete the
  OAuth app registration or change content, users, or settings.
- Saved connection names are stored together as a JSON map in the `options` table under
  `plugin:connected-apps:connection-labels`; no schema migration is needed.
- No EmDash core patch is involved: this plugin uses only official EmDash surfaces (descriptor,
  admin page, site API route). Connections get a date-based default name and can be renamed in
  the admin page; renaming writes the label through the site API into the options map above.
