// Payment-owned transfer proof: upload validation, private storage key,
// serve authorization, deletion. Proof is cashier evidence — a seller
// (community or any other) never stores or serves it. Legacy proofs
// written under the community prefix stay readable during transition;
// new proofs are only ever written under the payment prefix.
export const PROOF_PREFIX = "payment/private/proof/";
/** Read-only transition prefix (proofs uploaded before P3). */
export const LEGACY_PROOF_PREFIX = "community/private/proof/";
export const PROOF_MAX_BYTES = 5 * 1024 * 1024;

export interface ProofMedia {
  put(key: string, value: ArrayBuffer | Uint8Array, opts?: unknown): Promise<unknown>;
  get(key: string): Promise<{ body?: unknown; arrayBuffer?: () => Promise<ArrayBuffer>;
    httpMetadata?: { contentType?: string } } | null>;
  delete(key: string): Promise<unknown>;
  head?(key: string): Promise<unknown | null>;
}

let injectedMedia: ProofMedia | null = null;
/** Host/test injection (configurePaymentCore forwards here). */
export function configureProofMedia(media: ProofMedia | null): void {
  injectedMedia = media;
}
export async function getProofMedia(): Promise<ProofMedia | null> {
  if (injectedMedia) return injectedMedia;
  try {
    const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
    return (env.MEDIA as ProofMedia | undefined) ?? null;
  } catch { return null; }
}

const KEY_RE = /^[A-Za-z0-9._-]+$/;
export function isProofKey(key: string): boolean {
  return (key.startsWith(PROOF_PREFIX) || key.startsWith(LEGACY_PROOF_PREFIX))
    && KEY_RE.test(key.slice(key.lastIndexOf("/") + 1))
    && !key.includes("..");
}
/** Canonical stored URL for a proof key (host route
 *  src/pages/api/payment/[...path].ts forwards to
 *  handlePaymentRequest, which authorizes before serving bytes).
 *  This is the ONE proof URL maker — UI/email/desk never hand-build
 *  a proof address (Stage 2 §3.1, LT-10). */
export function proofUrlForKey(key: string): string {
  return `/api/payment/proof/${key}`;
}

/** Canonical SERVED proof link: stored URL + the order it belongs to.
 *  Serving requires order_id so authorization can check the key is
 *  that order's own proof (canServeProof); a bare stored proof_url
 *  is not a working link and must never be handed to a human. */
export function proofUrlForOrder(
  urlOrKey: string | null | undefined, orderId: string,
): string | null {
  const key = proofKeyFromUrl(urlOrKey);
  if (!key || !orderId) return null;
  return `${proofUrlForKey(key)}?order_id=${encodeURIComponent(orderId)}`;
}

/** Accept a bare key, the canonical payment URL, or a legacy community
 *  media URL; return the storage key or null. Shape alone is never
 *  proof of ownership — orders.ts verifies the object exists and the
 *  caller owns the order before accepting it. */
export function proofKeyFromUrl(urlOrKey: string | null | undefined): string | null {
  const v = (urlOrKey ?? "").trim();
  if (!v) return null;
  if (isProofKey(v)) return v;
  // Canonical served link carries ?order_id= (proofUrlForOrder);
  // the query is addressing, not part of the storage key.
  const payment = v.match(/^\/api\/payment\/proof\/((?:payment|community)\/private\/proof\/[A-Za-z0-9._-]+)(?:\?[^#]*)?$/);
  if (payment) return payment[1];
  const legacy = v.match(/^\/api\/community\/media\/(community\/private\/proof\/[A-Za-z0-9._-]+)(?:\?[^#]*)?$/);
  if (legacy) return legacy[1];
  return null;
}

export interface ProofImageInfo { contentType: string; ext: string }
/** Magic-byte validation: declared type / filename are never trusted. */
export function validateProofUpload(
  bytes: Uint8Array, _declaredType?: string | null,
): ProofImageInfo {
  if (!bytes || bytes.length === 0) throw new Error("Upload a proof image first.");
  if (bytes.length > PROOF_MAX_BYTES)
    throw new Error(`Proof image is too large (max ${Math.round(PROOF_MAX_BYTES / 1024 / 1024)} MB).`);
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { contentType: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
    return { contentType: "image/png", ext: "png" };
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF"
    && String.fromCharCode(...b.slice(8, 12)) === "WEBP")
    return { contentType: "image/webp", ext: "webp" };
  if (b.length >= 6 && String.fromCharCode(...b.slice(0, 6)).match(/^GIF8[79]a$/))
    return { contentType: "image/gif", ext: "gif" };
  throw new Error("Proof must be a JPG, PNG, WebP or GIF image.");
}

export function newProofKey(ext: string): string {
  return `${PROOF_PREFIX}${crypto.randomUUID()}.${ext}`;
}

export async function storeProof(
  media: ProofMedia, bytes: Uint8Array, declaredType?: string | null,
): Promise<{ key: string; url: string; contentType: string }> {
  const info = validateProofUpload(bytes, declaredType);
  const key = newProofKey(info.ext);
  await media.put(key, bytes, { httpMetadata: { contentType: info.contentType } });
  return { key, url: proofUrlForKey(key), contentType: info.contentType };
}

export async function proofExists(media: ProofMedia, key: string): Promise<boolean> {
  if (media.head) return (await media.head(key).catch(() => null)) != null;
  return (await media.get(key).catch(() => null)) != null;
}

/** Best-effort delete on reject/replace. Only proof prefixes, ever. */
export async function deleteProof(
  media: ProofMedia | null, urlOrKey: string | null | undefined,
): Promise<boolean> {
  const key = proofKeyFromUrl(urlOrKey);
  if (!media || !key) return false;
  try { await media.delete(key); return true; } catch { return false; }
}

export interface ProofServeAuth {
  /** Order the proof belongs to (its stored proof_url must match key). */
  order: { user_id?: string | null; proof_url?: string | null };
  key: string;
  userId?: string | null;
  /** Team/admin viewer — capability flag computed by caller. */
  isTeam?: boolean;
  /** Guest token already verified against THIS order by caller. */
  guestTokenValid?: boolean;
}
/** Who may see a proof: the buyer who owns the order, payment team, or
 *  a guest holding this order's token. The key must be the order's own
 *  stored proof — a guessed/other order's key never serves. */
export function canServeProof(auth: ProofServeAuth): boolean {
  if (!isProofKey(auth.key)) return false;
  if (proofKeyFromUrl(auth.order.proof_url) !== auth.key) return false;
  if (auth.isTeam) return true;
  if (auth.guestTokenValid) return true;
  return !!auth.userId && !!auth.order.user_id && auth.order.user_id === auth.userId;
}

export async function serveProof(
  media: ProofMedia, auth: ProofServeAuth,
): Promise<{ body: ArrayBuffer; contentType: string } | null> {
  if (!canServeProof(auth)) return null;
  const obj = await media.get(auth.key).catch(() => null);
  if (!obj) return null;
  const body = obj.arrayBuffer
    ? await obj.arrayBuffer()
    : obj.body instanceof ArrayBuffer ? obj.body
    : obj.body instanceof Uint8Array ? obj.body.buffer as ArrayBuffer
    : null;
  if (!body) return null;
  return { body, contentType: obj.httpMetadata?.contentType ?? "application/octet-stream" };
}
