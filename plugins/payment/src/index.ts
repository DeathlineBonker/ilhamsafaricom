import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA } from "./constants";
export { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA } from "./constants";
export const paymentDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
  settingsSchema: SETTINGS_SCHEMA,
  adminEntry: new URL("./admin.tsx", import.meta.url).pathname,
  adminPages: [...ADMIN_PAGES],
};
