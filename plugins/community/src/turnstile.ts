// Contract 4: optional Cloudflare Turnstile during raid mode.
// Configured via env (never repo): TURNSTILE_SITE_KEY (public, rendered
// in the join form) + TURNSTILE_SECRET_KEY (secret, server verify only).
// Unconfigured = feature off: raid mode keeps pausing new joins exactly
// as before. Configured = raid joins may proceed with a verified token;
// a missing/invalid token fails closed.
export interface TurnstileConfig { siteKey: string; secretKey: string }

export function turnstileConfig(env: Record<string, unknown> | null | undefined): TurnstileConfig | null {
  const siteKey = typeof env?.TURNSTILE_SITE_KEY === "string" ? env.TURNSTILE_SITE_KEY.trim() : "";
  const secretKey = typeof env?.TURNSTILE_SECRET_KEY === "string" ? env.TURNSTILE_SECRET_KEY.trim() : "";
  // Both or neither: a secret without a site key cannot render a widget,
  // a site key without a secret cannot verify — either half alone is off
  // (raid pause stays), never a half-open gate.
  return siteKey && secretKey ? { siteKey, secretKey } : null;
}

export type TurnstileVerdict =
  | { ok: true }
  | { ok: false; reason: "missing-token" | "rejected" | "verify-unavailable" };

export async function verifyTurnstile(
  config: TurnstileConfig,
  token: string | null | undefined,
  remoteIp: string,
  fetchFn: typeof fetch = fetch,
): Promise<TurnstileVerdict> {
  if (!token?.trim()) return { ok: false, reason: "missing-token" };
  try {
    const body = new URLSearchParams({ secret: config.secretKey, response: token.trim() });
    if (remoteIp && remoteIp !== "unknown") body.set("remoteip", remoteIp);
    const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) return { ok: false, reason: "verify-unavailable" };
    const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
    return data?.success === true ? { ok: true } : { ok: false, reason: "rejected" };
  } catch {
    // Network failure during a raid: fail closed, joins stay paused.
    return { ok: false, reason: "verify-unavailable" };
  }
}

/** Raid join decision, pure: may this join proceed past the raid brake? */
export function raidJoinDecision(input: {
  raidMode: boolean; staff: boolean; configured: boolean; verified: boolean;
}): "allow" | "paused" | "needs-turnstile" {
  if (!input.raidMode || input.staff) return "allow";
  if (!input.configured) return "paused";
  return input.verified ? "allow" : "needs-turnstile";
}
