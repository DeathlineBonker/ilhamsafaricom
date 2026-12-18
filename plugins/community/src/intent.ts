// One sign-in door (S1): the ONE owner of pre-auth intent — what a
// visitor meant to do before signing in (returnTo, paid plan/offer,
// invite, referral, explicit-join wish). Validation lives here only;
// sign-in, join, checkout and middleware all call these functions so
// the rules can never drift apart again. Pure module (no DB, no
// Astro): safe in middleware and in the browser bundle.
//
// Sign-in IS joining (Henry, 2026-12-17): no JOIN GROUP confirmation
// screen. Intent only routes a signed-in person to what they meant
// to do; membership is created automatically for a public, open
// community (store.joinCommunity). /join remains only as the
// auto-processing door for invite/referral redemption and the
// explicit screen for private/invite-only/raid/left/banned.
import { COMMUNITY_PATH, TIER_SLOTS, type TierSlot } from "./constants";
import { canRoleNumber } from "./capability";

export const INTENT_COOKIE = "sdq_intent";
/** 30 min: covers the 15-min email token plus inbox-opening buffer. */
export const INTENT_TTL_SECONDS = 30 * 60;
/** Pre-S1 cookies, still read once (folded into intent) and cleared. */
export const LEGACY_RETURN_TO_COOKIE = "sdq_return_to";
export const LEGACY_INVITE_COOKIE = "sdq_invite";
export const REFERRAL_COOKIE_NAME = "sdq_ref";
/** Referral attribution window: 30 days. Deliberately far longer
 *  than the 30-minute sign-in intent — a friend may open the invite
 *  link, think it over, and only sign in days later. The intent
 *  cookie expiring must never lose the attribution, so every
 *  signed-in landing / auto-join door folds this cookie back in
 *  (foldReferralCookie) instead of trusting intent.ref alone. */
export const REFERRAL_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SSO_RETURN_COOKIE = "mcp_sso_return";
/** Every cookie that carries one person's intent: cleared on logout so
 *  the next person on a shared device inherits nothing. */
export const INTENT_COOKIE_NAMES = [
  INTENT_COOKIE, LEGACY_RETURN_TO_COOKIE, LEGACY_INVITE_COOKIE,
  REFERRAL_COOKIE_NAME, SSO_RETURN_COOKIE,
] as const;

export interface SignInIntent {
  returnTo?: string;
  plan?: TierSlot;
  offer?: string;
  invite?: string;
  ref?: string;
  /** Came through /join: wants the community after auth (auto-join). */
  join?: boolean;
}

export function validateReturnTo(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  if (!v || v.length > 512) return "";
  if (!v.startsWith("/") || v.startsWith("//")) return "";
  if (v.includes("\\") || /[\u0000-\u0020\u007f]/.test(v)) return "";
  return v;
}

export function validatePlan(raw: string | null | undefined): TierSlot | null {
  return (TIER_SLOTS as readonly string[]).includes(raw ?? "")
    ? (raw as TierSlot) : null;
}

export function validateOffer(raw: string | null | undefined): string {
  const v = raw ?? "";
  return /^[A-Za-z0-9:_-]{1,120}$/.test(v) ? v : "";
}

export function validateInviteCode(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(v) ? v : "";
}

export function normalizeRefCode(raw: string | null | undefined): string {
  const code = (raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{6,16}$/.test(code) ? code : "";
}

/** Validate raw params into an intent; anything invalid is dropped. */
export function intentFromParams(
  params: URLSearchParams,
  opts: { join?: boolean } = {},
): SignInIntent {
  const intent: SignInIntent = {};
  const returnTo = validateReturnTo(params.get("returnTo"));
  if (returnTo) intent.returnTo = returnTo;
  const plan = validatePlan(params.get("plan"));
  if (plan) intent.plan = plan;
  const offer = validateOffer(params.get("offer"));
  if (offer) intent.offer = offer;
  const invite = validateInviteCode(params.get("invite"));
  if (invite) intent.invite = invite;
  const ref = normalizeRefCode(params.get("ref"));
  if (ref) intent.ref = ref;
  if (opts.join || params.get("join") === "1") intent.join = true;
  return intent;
}

export function hasIntent(intent: SignInIntent): boolean {
  return Object.keys(intent).length > 0;
}

/** Override wins field-by-field (fresh URL params over stored cookie). */
export function mergeIntent(base: SignInIntent, override: SignInIntent): SignInIntent {
  return { ...base, ...override };
}

/** Fold the 30-day referral cookie into an intent whose 30-minute
 *  cookie may already have expired. A ref already in the intent
 *  (fresh link / live intent cookie) wins — the newest invite the
 *  person actually opened is the attribution; the long-lived
 *  cookie only fills the gap the expired intent left. Junk cookie
 *  values are dropped by the same validation as ?ref=. */
export function foldReferralCookie(
  intent: SignInIntent,
  cookieValue: string | null | undefined,
): SignInIntent {
  if (intent.ref) return intent;
  const ref = normalizeRefCode(cookieValue);
  return ref ? { ...intent, ref } : intent;
}

export function intentToParams(intent: SignInIntent): URLSearchParams {
  const params = new URLSearchParams();
  if (intent.returnTo) params.set("returnTo", intent.returnTo);
  if (intent.plan) params.set("plan", intent.plan);
  if (intent.offer) params.set("offer", intent.offer);
  if (intent.invite) params.set("invite", intent.invite);
  if (intent.ref) params.set("ref", intent.ref);
  if (intent.join) params.set("join", "1");
  return params;
}

const b64urlEncode = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlDecode = (value: string): string => {
  const bin = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

export function encodeIntent(intent: SignInIntent): string {
  return b64urlEncode(JSON.stringify(intent));
}

/** Cookie value -> validated intent. Tampered/garbage values yield {}. */
export function decodeIntent(value: string | null | undefined): SignInIntent {
  if (!value) return {};
  try {
    const raw = JSON.parse(b64urlDecode(value)) as Record<string, unknown>;
    if (!raw || typeof raw !== "object") return {};
    const params = new URLSearchParams();
    for (const key of ["returnTo", "plan", "offer", "invite", "ref"] as const) {
      if (typeof raw[key] === "string") params.set(key, raw[key] as string);
    }
    if (raw.join === true) params.set("join", "1");
    return intentFromParams(params);
  } catch {
    return {};
  }
}

/** Astro.cookies.set options for the intent cookie (one shape). */
export function intentCookieOptions(secure: boolean) {
  return {
    path: "/", maxAge: INTENT_TTL_SECONDS,
    httpOnly: true, sameSite: "lax" as const, secure,
  };
}

/** Astro.cookies.set options for the referral cookie (one shape,
 *  so join/sign-in can never drift on lifetime or flags). */
export function referralCookieOptions(secure: boolean) {
  return {
    path: "/", maxAge: REFERRAL_TTL_SECONDS,
    httpOnly: true, sameSite: "lax" as const, secure,
  };
}

export function clearCookieHeader(name: string, secure: boolean): string {
  return [
    `${name}=`, "Path=/", "Max-Age=0", "HttpOnly", "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/** Best-effort client-side sweep (the cookies are httpOnly, so the
 *  server clears them on the logout response; this covers any legacy
 *  non-httpOnly copy). */
export function clearIntentCookiesClient(): void {
  for (const name of INTENT_COOKIE_NAMES) {
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
  }
}

const paidPlan = (intent: SignInIntent): boolean =>
  intent.plan === "premium" || intent.plan === "vip";

function joinTarget(intent: SignInIntent): string {
  const qs = intentToParams(intent).toString();
  return `${COMMUNITY_PATH}/join${qs ? `?${qs}` : ""}`;
}
/** THE one checkout door href (Kontrak H §3a.1): an entry that
 *  already knows the tier links straight to checkout with that tier
 *  selected — Plans is only for choosing a plan. Offer omitted =
 *  checkout picks the default period server-side. */
export function checkoutPath(plan: TierSlot, offer?: string): string {
  return `${COMMUNITY_PATH}/checkout?tier=${plan}` +
    (offer ? `&offer=${encodeURIComponent(offer)}` : "");
}
function checkoutTarget(intent: SignInIntent): string {
  return checkoutPath(intent.plan!, intent.offer);
}

export type LandingStatus = "active" | "left" | "banned" | null;

/**
 * The landing table (one decision owner). `status` is the membership
 * status when the caller knows it (sign-in page); middleware passes
 * "unknown" and intent that needs a membership decision routes to the
 * /join screen, which applies the same table with the real status.
 * Returns null when the current page should simply render.
 */
export function decideLanding(input: {
  role?: number | null;
  status: LandingStatus | "unknown";
  intent: SignInIntent;
}): string | null {
  const { intent } = input;
  const staff = canRoleNumber(input.role, "gate.view");
  if (input.status === "banned") return joinTarget(intent);
  if (input.status === "left") return joinTarget(intent);
  if (staff) {
    if (intent.invite) return joinTarget(intent);
    if (paidPlan(intent)) return checkoutTarget(intent);
    if (intent.returnTo) return intent.returnTo;
    if (intent.join) return COMMUNITY_PATH;
    return `${COMMUNITY_PATH}/manage`;
  }
  if (input.status === "active") {
    if (intent.invite) return joinTarget(intent);
    if (paidPlan(intent)) return checkoutTarget(intent);
    if (intent.returnTo) return intent.returnTo;
    return COMMUNITY_PATH;
  }
  // Non-member, or status unknown (middleware): sign-in auto-joins a
  // public, open community, so land on the intent itself — paid plan
  // to checkout (tier known, period defaulted there), returnTo
  // straight there. Only invite/referral
  // redemption routes through /join, which now auto-processes and
  // redirects without a confirmation click. No intent: feed (the
  // feed's membership doors create the row on arrival).
  if (intent.invite || intent.ref) return joinTarget(intent);
  if (paidPlan(intent)) return checkoutTarget(intent);
  if (intent.returnTo) return intent.returnTo;
  return input.status === "unknown" && !intent.join ? null : COMMUNITY_PATH;
}
