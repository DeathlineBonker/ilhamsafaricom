// Pure validation helpers for Mailketing settings and the test-email request.
// No EmDash imports: these are unit-testable in isolation.

/** Minimal email check: one "@", non-empty local/domain, a dot in the domain. */
export function isValidEmail(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const email = value.trim();
  if (!email || email.length > 254 || /\s/.test(email)) return false;
  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@") || at === email.length - 1) return false;
  const domain = email.slice(at + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

export type TestEmailInput = { to: string };

/** Validate the POST body of the test-email endpoint. Returns the recipient or an error. */
export function validateTestEmailInput(
  body: unknown,
): { ok: true; value: TestEmailInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object with a \"to\" email address." };
  }
  const to = (body as Record<string, unknown>).to;
  if (!isValidEmail(to)) {
    return { ok: false, error: "A valid recipient email address (\"to\") is required." };
  }
  return { ok: true, value: { to: (to as string).trim() } };
}
