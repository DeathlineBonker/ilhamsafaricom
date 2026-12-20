export interface ContactInput { name: string; email: string; message: string; locale: "en" | "id" }

/** Pure validation for the public contact form (unit-tested). */
export function validateContactInput(body: unknown):
  | { ok: true; value: ContactInput }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid request." };
  const b = body as Record<string, unknown>;
  const id = b.locale === "id";
  const err = (en: string, idn: string) => ({ ok: false as const, error: id ? idn : en });
  // Honeypot: real visitors never fill the hidden "company" field.
  if (typeof b.company === "string" && b.company.trim()) return err("Invalid request.", "Permintaan tidak valid.");
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const email = typeof b.email === "string" ? b.email.trim() : "";
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (name.length < 2 || name.length > 120) return err("Please enter your name.", "Isi namamu.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return err("Please enter a valid email address.", "Isi email yang valid.");
  if (message.length < 10 || message.length > 5000)
    return err("Please write a message of at least 10 characters.", "Pesan minimal 10 karakter.");
  return { ok: true, value: { name, email, message, locale: id ? "id" : "en" } };
}
