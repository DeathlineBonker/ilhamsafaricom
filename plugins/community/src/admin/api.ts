// Shared route caller for the community dashboard tabs.
// Site door (BA B2): BA-only staff/moderators have no EmDash session,
// so Manage calls go to /api/community/manage/<route>; the plugin
// routes stay for the EmDash admin host. Envelope is identical.
import { apiJson } from "../../../../src/lib/api";

const BASE = "/api/community/manage";

export async function call<T>(
  route: string, body: unknown, signal?: AbortSignal,
): Promise<T> {
  const out = await apiJson<T>(`${BASE}/${route}`, {
    credentials: "same-origin",
    method: "POST",
    body: JSON.stringify(body ?? {}),
    signal,
  });
  if (!out.ok) {
    if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
    throw new Error(out.error || `Request failed (${out.status})`);
  }
  return out.data as T;
}

// Short-lived read cache + in-flight dedupe (Stage 8 perf): repeated reads
// of slow-changing lists (course catalogue for the grant picker) hit the
// network once per TTL instead of once per open. Mutations call
// invalidateCache() for the affected prefix.
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

export function callCached<T>(
  key: string,
  route: string,
  body: unknown,
  ttlMs = 60_000,
): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = call<T>(route, body).catch((e) => {
    cache.delete(key); // never cache failures
    throw e;
  });
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function invalidateCache(prefix: string): void {
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
}

// Gate Stage 2: one-click gate.set (staff-only server-side, audit logged).
export interface GateSetRequest {
  target: "course" | "module" | "lesson";
  target_id: string;
  gate_tier?: "free" | "member" | "standard" | "premium" | "vip";
  gate_level?: number;
  gate_mode?: "inherit" | "custom";
  apply_to_children?: boolean;
}
export function gateSetBody(req: GateSetRequest): Record<string, unknown> {
  return { action: "gate.set", ...req };
}
