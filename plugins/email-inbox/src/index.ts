// Build-time descriptor; register in astro.config.mjs. Worker code must not import this file.
import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export const emailInboxDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
  // React admin module, loaded by EmDash for the inbox page.
  adminEntry: new URL("./admin.tsx", import.meta.url).pathname,
  adminPages: [...ADMIN_PAGES],
};
