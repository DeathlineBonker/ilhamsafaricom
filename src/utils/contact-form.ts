export interface ContactInput { name: string; email: string; message: string; locale: "en" | "id" }

/** Pure validation for the public contact form (unit-tested). */
export function validateContactInput(body: unknown):
  | { ok: true; value: ContactInput }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid request." };
  const b = body as Record<string, unknown>;
  // Honeypot: real visitors never fill the hidden "company" field.
  if (typeof b.company === "string" && b.company.trim()) return { ok: false, error: "Invalid request." };
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const email = typeof b.email === "string" ? b.email.trim() : "";
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (name.length < 2 || name.length > 120) return { ok: false, error: "Please enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return { ok: false, error: "Please enter a valid email address." };
  if (message.length < 10 || message.length > 5000)
    return { ok: false, error: "Please write a message of at least 10 characters." };
  return { ok: true, value: { name, email, message, locale: b.locale === "id" ? "id" : "en" } };
}
