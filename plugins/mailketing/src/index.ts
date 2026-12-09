import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";

export { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export { sendViaMailketing } from "./mailer";
export type { MailketingMessage, MailketingResult, MailketingSendOptions, FetchFunction } from "./mailer";

export const mailketingDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
};
