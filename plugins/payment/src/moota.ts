// Moota client + pure matching/verification helpers (unit-testable).
// Docs: OAuth2 Bearer token; webhook payload is an array of mutations
// {account_number,date,description,amount,type:"CR"|"DB",balance,mutation_id}
// with header `Signature` = HMAC-SHA256(raw body, webhook secret), hex.
export interface Mutation {
  account_number?: string;
  date?: string;
  description?: string;
  amount: number;
  type: string;
  mutation_id?: string;
}

export function parseMutations(payload: unknown): Mutation[] {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as any)?.data)
      ? (payload as any).data
      : [];
  return list
    .filter((m: any) => m && typeof m === "object")
    .map((m: any) => ({
      account_number: m.account_number ? String(m.account_number) : undefined,
      date: m.date ? String(m.date) : undefined,
      description: m.description ? String(m.description) : undefined,
      amount: Math.round(Number(m.amount) || 0),
      type: String(m.type ?? "").toUpperCase(),
      mutation_id: m.mutation_id ? String(m.mutation_id) : undefined,
    }))
    .filter((m: Mutation) => m.amount > 0);
}

export interface MatchOptions {
  /** Mutation ids already consumed by earlier paid orders (replay guard). */
  usedMutationIds?: ReadonlySet<string>;
  /** Configured receiving account; enforced when the mutation carries one. */
  accountNumber?: string;
  /** P1-7 late-payment recovery: a transfer that lands after expiry
   *  still pays its (expired) order within this grace window. */
  lateGraceMs?: number;
}
const digits = (s: string) => s.replace(/\D/g, "");
/** Moota dates arrive as ISO or "YYYY-MM-DD HH:mm:ss"; NaN when unusable. */
export function mutationTime(date?: string): number {
  if (!date) return NaN;
  const t = Date.parse(date.includes("T") ? date : date.replace(" ", "T"));
  return t;
}
/** P0 replay guard: a mutation only pays an order created before it
 *  (10 min clock skew) and not yet expired at mutation time. An old
 *  mutation can therefore never pay a future order with the same total. */
export function mutationInWindow(
  order: { created_at?: string; expires_at?: string }, mutation: Mutation,
  lateGraceMs = 0,
): boolean {
  if (!order.created_at) return true; // legacy/unit orders without window
  const t = mutationTime(mutation.date);
  if (!Number.isFinite(t)) return false;
  if (t < Date.parse(order.created_at) - 10 * 60_000) return false;
  if (order.expires_at && t > Date.parse(order.expires_at) + lateGraceMs) return false;
  return true;
}

/** Credit mutations whose amount exactly equals an order total. */
export function matchMutations<
  T extends { id: string; total: number; created_at?: string; expires_at?: string; method?: string },
>(
  orders: T[],
  mutations: Mutation[],
  opts: MatchOptions = {},
): { order: T; mutation: Mutation }[] {
  const credits = mutations.filter((m) => m.type === "CR");
  const used = new Set<string>(opts.usedMutationIds ?? []);
  const account = opts.accountNumber ? digits(opts.accountNumber) : "";
  const out: { order: T; mutation: Mutation }[] = [];
  for (const order of orders) {
    // Bank mutations only ever pay bank-transfer orders (current id +
    // legacy manual-bank/moota rows): a transfer equal to a hosted
    // order total must not mark that hosted order paid via Moota.
    if (order.method && order.method !== "bank-transfer"
        && order.method !== "manual-bank" && order.method !== "moota") continue;
    const mutation = credits.find(
      (m) => m.amount === order.total
        && !(m.mutation_id && used.has(m.mutation_id))
        && mutationInWindow(order, m, opts.lateGraceMs ?? 0)
        && !(account && m.account_number && digits(m.account_number) !== account),
    );
    if (mutation) {
      if (mutation.mutation_id) used.add(mutation.mutation_id);
      out.push({ order, mutation });
    }
  }
  return out;
}

export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyWebhookSignature(
  secret: string, body: string, signature: string | null,
): Promise<boolean> {
  if (!secret || !signature) return false;
  const expected = await hmacSha256Hex(secret, body);
  const given = signature.trim().toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export interface MootaConfig { apiToken: string; apiBase: string }

export async function fetchMutations(
  config: MootaConfig,
  fetchFn: typeof fetch = fetch,
): Promise<Mutation[]> {
  const base = config.apiBase.replace(/\/+$/, "");
  const res = await fetchFn(`${base}/mutation`, {
    headers: { Authorization: `Bearer ${config.apiToken}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Moota API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return parseMutations(await res.json());
}

// Payment-owned format (format.ts); re-exported so existing payment
// callers/tests keep one import door. Never import a seller for this.
export { formatIdr } from "./format";
