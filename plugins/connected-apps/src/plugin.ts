import { definePlugin } from "emdash";
// Never import ./index here (build-time descriptor with file-path code); see constants.ts.
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";

// The admin page reads and mutates OAuth connections through src/pages/api/connected-apps.ts,
// because plugin context has no access to EmDash's core sign-in tables.
export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    admin: { pages: [...ADMIN_PAGES] },
  } as any);
}

export default createPlugin;
