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

/** Credit mutations whose amount exactly equals an order total. */
export function matchMutations<T extends { id: string; total: number }>(
  orders: T[],
  mutations: Mutation[],
): { order: T; mutation: Mutation }[] {
  const credits = mutations.filter((m) => m.type === "CR");
  const used = new Set<string>();
  const out: { order: T; mutation: Mutation }[] = [];
  for (const order of orders) {
    const mutation = credits.find(
      (m) => m.amount === order.total && !(m.mutation_id && used.has(m.mutation_id)),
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

export function formatIdr(amount: number): string {
  return "Rp" + Math.round(amount).toLocaleString("id-ID");
}
