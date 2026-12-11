// Build-time descriptor, registered in astro.config.mjs `plugins: []`.
// Worker code (plugin.ts) must never import this file; shared values live in constants.ts.
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";

export { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export const communityDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
  adminEntry: new URL("./admin.tsx", import.meta.url).pathname,
  adminPages: [...ADMIN_PAGES],
};
