// Build-time descriptor, registered in astro.config.mjs.
// Runtime code imports ./public.ts, never this file.
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export const analyticsDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
};
