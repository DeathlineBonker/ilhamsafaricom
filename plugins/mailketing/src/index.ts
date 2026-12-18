import { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_KEYS, SETTINGS_SCHEMA } from "./constants";

export { ADMIN_PAGES, PLUGIN_ID, PLUGIN_VERSION, SETTINGS_SCHEMA, TEST_EMAIL_API_PATH } from "./constants";
// Consume-once provider messageId for callers that just sent through the
// pipeline (EmDash discards the email:deliver hook return value). See
// mailer.ts. sendViaMailketing itself is NOT exported: no direct door.
export { takeLastDeliveryMessageId } from "./mailer";
export type { MailketingMessage, MailketingResult } from "./mailer";

export const mailketingDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
  // Settings schema for the auto-generated admin settings form and the
  // built-in plugin settings API (/_emdash/api/admin/plugins/mailketing/settings).
  settingsSchema: SETTINGS_SCHEMA,
  // React admin page, loaded only inside the EmDash admin.
  adminEntry: new URL("./admin.tsx", import.meta.url).pathname,
  adminPages: [...ADMIN_PAGES],
};

export { sendSiteEmail, SiteEmailNotConfiguredError } from "./door";
export type { SiteEmailMessage, SiteEmailResult } from "./door";
