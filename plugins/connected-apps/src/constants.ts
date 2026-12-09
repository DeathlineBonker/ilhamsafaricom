// Plain values shared by the descriptor (index.ts), the Worker code (plugin.ts) and the admin page.
// No imports and no file-path code: plugin.ts runs inside the Worker and must never import index.ts.
export const PLUGIN_ID = "connected-apps";
export const PLUGIN_VERSION = "0.3.6";
export const ADMIN_PAGES = [{ path: "/connections", label: "Connected apps", icon: "plug" }] as const;
// Site endpoint that lists, renames and revokes connections (src/pages/api/connected-apps.ts).
export const API_PATH = "/api/connected-apps";
// The options-table key holding the labels JSON map: connection id -> label.
export const LABELS_OPTIONS_KEY = "plugin:connected-apps:connection-labels";
