import { siteConfig } from "../../../site.config";

export const PLUGIN_ID = "mailketing";
export const PLUGIN_VERSION = "0.1.0";
export const MAILKETING_API_URL = "https://api.mailketing.co.id/api/v2/send";

// Admin page for the Mailketing dashboard (settings + test email).
export const ADMIN_PAGES = [{ path: "/settings", label: "Mailketing", icon: "envelope" }] as const;
// Same-origin API route that sends a test email (src/pages/api/mailketing-settings.ts).
export const TEST_EMAIL_API_PATH = "/api/mailketing-settings";
// Options-table keys are `plugin:mailketing:settings:<key>` (EmDash plugin settings).
// The `apiToken` field is a `secret`: encrypted at rest, write-only, never echoed back.
export const SETTINGS_SCHEMA = {
  apiToken: {
    type: "secret" as const,
    label: "API token",
    description: "Bearer token from Mailketing Dashboard → Settings → API Email.",
  },
  fromEmail: {
    type: "email" as const,
    label: "From email",
    description: "Default sender email. The domain must be verified in Mailketing.",
    placeholder: siteConfig.mailFromEmail,
  },
  fromName: {
    type: "string" as const,
    label: "From name",
    description: "Default sender display name.",
    default: siteConfig.mailFromName,
  },
};
export const SETTINGS_KEYS = {
  apiToken: "apiToken",
  fromEmail: "fromEmail",
  fromName: "fromName",
} as const;
