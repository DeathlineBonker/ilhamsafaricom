// One pagination owner (pagination contract phase 1). Every list that
// can grow pages through these helpers — no parallel page math, no
// silent caps. Two UI patterns share this foundation:
//   A. Load more (cursor) for chronological member streams.
//   B. Prev/Next + "Page N of M · T" (offset, clamped) for work desks.
// Ordering contract: every paged list sorts by a stable key ending in
// a unique tie-breaker (`id`), so equal timestamps can never swap
// places between pages (duplicates/skips).

export interface PageMeta {
  page: number;
  pages: number;
  perPage: number;
  total: number;
  offset: number;
  hasNext: boolean;
  hasPrev: boolean;
}

/** One response shape for paged lists. `total` is null only for pure
 *  cursor streams where no honest count exists; UI must never invent
 *  a number from hasMore. */
export interface PageResult<T> {
  items: T[];
  total: number | null;
  hasMore: boolean;
  nextCursor: string | null;
}

const intOr = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
};

/** The one page-size rule: finite integer clamped to [1, max]. */
export function clampLimit(
  value: unknown,
  opts: { default: number; max: number },
): number {
  return Math.min(opts.max, Math.max(1, intOr(value, opts.default)));
}

/** Offset page math with clamping: page 999 of 3 is page 3, never an
 *  empty list with a broken range. Replaces queuePage/clampPage and
 *  every hand-rolled offset computation. */
export function pageMeta(total: number, page: unknown, perPage: number): PageMeta {
  const size = clampLimit(perPage, { default: 20, max: 500 });
  const count = Math.max(0, intOr(total, 0));
  const pages = Math.max(1, Math.ceil(count / size));
  const current = Math.min(Math.max(1, intOr(page, 1)), pages);
  return {
    page: current,
    pages,
    perPage: size,
    total: count,
    offset: (current - 1) * size,
    hasNext: current < pages,
    hasPrev: current > 1,
  };
}

// Cursor: opaque base64url JSON of the last row's sort key, e.g.
// { t: created_at, id }. Values are strings/numbers only. A broken
// or foreign cursor decodes to null = first page, never a 500.
export type CursorKey = Record<string, string | number>;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function bytesToB64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += B64[c & 63];
  }
  return out;
}

function b64urlToBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) return null;
  const bytes: number[] = [];
  let acc = 0, bits = 0;
  for (const ch of s) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
  }
  return new Uint8Array(bytes);
}

export function encodeCursor(key: CursorKey): string {
  return bytesToB64url(new TextEncoder().encode(JSON.stringify(key)));
}

export function decodeCursor(raw: unknown): CursorKey | null {
  if (typeof raw !== "string" || !raw || raw.length > 512) return null;
  const bytes = b64urlToBytes(raw);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (!entries.length || entries.length > 6) return null;
    for (const [k, v] of entries) {
      if (!/^[a-z_][a-z0-9_]*$/i.test(k)) return null;
      if (typeof v !== "string" && typeof v !== "number") return null;
      if (typeof v === "string" && v.length > 200) return null;
      if (typeof v === "number" && !Number.isFinite(v)) return null;
    }
    return parsed as CursorKey;
  } catch {
    return null;
  }
}

/** Build the keyset WHERE fragment for "rows strictly after cursor"
 *  in a DESC sort ending in id DESC, e.g. ORDER BY created_at DESC,
 *  id DESC with columns ["r.created_at", "r.id"] and cursor
 *  { t, id } mapped in the same order. Returns SQL + binds, or an
 *  empty fragment for the first page. */
export function cursorAfterDesc(
  columns: string[],
  values: (string | number | undefined)[],
): { sql: string; binds: (string | number)[] } {
  if (values.some((v) => v === undefined) || columns.length !== values.length)
    return { sql: "", binds: [] };
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  for (let i = 0; i < columns.length; i++) {
    const eq = columns.slice(0, i).map((c) => `${c} = ?`).join(" AND ");
    parts.push(`(${eq ? `${eq} AND ` : ""}${columns[i]} < ?)`);
    binds.push(...(values.slice(0, i + 1) as (string | number)[]));
  }
  return { sql: `(${parts.join(" OR ")})`, binds };
}

/** Same, for an ASC sort ending in id ASC (comments chronology). */
export function cursorAfterAsc(
  columns: string[],
  values: (string | number | undefined)[],
): { sql: string; binds: (string | number)[] } {
  if (values.some((v) => v === undefined) || columns.length !== values.length)
    return { sql: "", binds: [] };
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  for (let i = 0; i < columns.length; i++) {
    const eq = columns.slice(0, i).map((c) => `${c} = ?`).join(" AND ");
    parts.push(`(${eq ? `${eq} AND ` : ""}${columns[i]} > ?)`);
    binds.push(...(values.slice(0, i + 1) as (string | number)[]));
  }
  return { sql: `(${parts.join(" OR ")})`, binds };
}
