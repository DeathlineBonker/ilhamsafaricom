// Resource x tier matrix data door (v17): every gated resource in one
// list with its unified gate {audience, level}, set/bulk-set without
// opening each resource, and plan benefits derived from real gates.
import { COMMUNITY_ID } from "./constants";
import {
  effectiveGate, gateForResource, gateTierRankSql, normalizeGateInput, postGate,
  parseRecapCadence,
  type DerivedBenefits, type GateTier, type ResourceGateRow, type ResourceKind,
  type TierSlot,
} from "./rules";
import { clampLimit, pageMeta } from "../../../src/lib/pagination";
import { getDb, logAdmin } from "./store";
import { purgeShared, sharedCached } from "./shared-cache";
import { tierExperienceBenefits, type TierQuotas } from "./tier-experience";

const TABLES: Record<ResourceKind, string> = {
  course: "community_courses", module: "community_modules", lesson: "community_lessons",
  quest: "community_quests", event: "community_events", category: "community_categories",
  post: "community_posts",
};

export interface ResourceGroupMeta {
  total: number; page: number; pages: number; page_size: number;
}
export interface ResourceList {
  resources: ResourceGateRow[];
  benefits: Record<TierSlot, DerivedBenefits>;
  /** Per-kind honest totals + clamped page (pagination phase 3). */
  groups: Partial<Record<ResourceKind, ResourceGroupMeta>>;
  /** Echo of the single-group request, null for the all-groups list. */
  group: ResourceKind | null;
}
export interface ListResourcesOpts {
  /** One kind only (its pager); omit for every kind, one page each. */
  group?: ResourceKind | string;
  page?: number;
  /** Per-kind page map for the all-groups list. */
  pages?: Partial<Record<ResourceKind, number>>;
  page_size?: number;
  q?: string;
  search?: string;
}


/**
 * One matrix row with the EFFECTIVE gate — the same answer the read
 * path gives. Post = stricter-of post/category (postGate), lesson =
 * course→module→lesson chain (effectiveGate), category null = free,
 * quest/event/course null = member. gate_tier/gate_level carry the
 * effective values (benefits derive from them); stored_* carry the
 * raw values the matrix select edits. Previously the matrix showed
 * the post's own (possibly wider) gate and lessons ignored their
 * module, so Plans promised what the gate would refuse (and hid
 * what it would allow).
 */
export function resourceGateRow(kind: ResourceKind, r: any): ResourceGateRow {
  const course = { gate_tier: r.course_gate_tier ?? null,
    gate_level: r.course_gate_level ?? 0, gate_mode: r.course_gate_mode ?? "custom" };
  const module = r.module_id
    ? { gate_tier: r.module_gate_tier ?? null,
        gate_level: r.module_gate_level ?? 0, gate_mode: r.module_gate_mode ?? "inherit" }
    : null;
  let gate: { tier: string; level: number };
  let parentTier: string | null = null;
  if (kind === "post") gate = postGate(r);
  else if (kind === "lesson") {
    gate = effectiveGate([course, ...(module ? [module] : []), r]);
    parentTier = effectiveGate([course, ...(module ? [module] : [])]).tier;
  } else if (kind === "module") {
    gate = effectiveGate([course, r]);
    parentTier = effectiveGate([course]).tier;
  } else if (kind === "course") gate = effectiveGate([r]);
  else if (kind === "category")
    gate = gateForResource({ gate_tier: r.gate_tier ?? "free", gate_level: r.gate_level });
  else gate = gateForResource(r); // quest/event: null = member
  return {
    kind, id: r.id, title: r.title,
    gate_tier: gate.tier, gate_level: gate.level,
    effective_gate_tier: gate.tier, effective_gate_level: gate.level,
    stored_gate_tier: r.gate_tier ?? null,
    stored_gate_level: r.gate_level ?? 0,
    gate_mode: r.gate_mode ?? "custom",
    read_only: kind === "category" ? r.gate_read_only === 1 : undefined,
    status: r.status ?? "published", ends_at: r.ends_at ?? null,
    parent_gate_tier: parentTier,
  } as ResourceGateRow;
}

// Per-kind matrix queries (pagination phase 3): every kind pages and
// searches on the server — posts included, no latest-200 cap — with
// an honest COUNT and a stable order ending in the unique id.
const GROUP_QUERIES: Record<ResourceKind, {
  select: string; from: string; title: string; order: string;
}> = {
  course: {
    select: "id, title, gate_tier, gate_level, gate_mode, status",
    from: "community_courses WHERE community_id = ?",
    title: "title", order: "sort_order, created_at, id",
  },
  module: {
    select: `m.id, m.title, m.gate_tier, m.gate_level, m.gate_mode, c.status,
        c.gate_tier AS course_gate_tier, c.gate_level AS course_gate_level, c.gate_mode AS course_gate_mode`,
    from: `community_modules m JOIN community_courses c ON c.id = m.course_id
      WHERE m.community_id = ?`,
    title: "m.title", order: "m.sort_order, m.created_at, m.id",
  },
  lesson: {
    select: `l.id, l.title, l.gate_tier, l.gate_level, l.gate_mode, c.status,
        c.gate_tier AS course_gate_tier, c.gate_level AS course_gate_level, c.gate_mode AS course_gate_mode,
        m.gate_tier AS module_gate_tier, m.gate_level AS module_gate_level, m.gate_mode AS module_gate_mode,
        l.module_id AS module_id`,
    from: `community_lessons l JOIN community_courses c ON c.id = l.course_id
      LEFT JOIN community_modules m ON m.id = l.module_id
      WHERE l.community_id = ?`,
    title: "l.title", order: "l.sort_order, l.created_at, l.id",
  },
  quest: {
    select: "id, title, gate_tier, gate_level, status",
    from: "community_quests WHERE community_id = ?",
    title: "title", order: "created_at DESC, id DESC",
  },
  event: {
    select: "id, title, gate_tier, gate_level, status, ends_at",
    from: "community_events WHERE community_id = ?",
    title: "title", order: "starts_at DESC, id DESC",
  },
  category: {
    select: "id, label AS title, gate_tier, gate_level, gate_read_only",
    from: "community_categories WHERE community_id = ? AND kind = 'feed'",
    title: "label", order: "sort_order, label, id",
  },
  post: {
    select: `p.id, p.title, p.gate_tier, p.gate_level, p.status,
        c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level`,
    from: `community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL`,
    title: "p.title", order: "p.created_at DESC, p.id DESC",
  },
};
const RESOURCE_KINDS = Object.keys(GROUP_QUERIES) as ResourceKind[];

/** Access matrix door. Zero-arg (manage-routes set/bulk/list today)
 *  returns page 1 of every kind + per-kind totals; opts page/search
 *  per kind on the server. Benefits always come from planBenefits
 *  over ALL resources, never from the loaded page. */
export async function listResources(
  arg?: Awaited<ReturnType<typeof getDb>> | ListResourcesOpts,
  optsArg: ListResourcesOpts = {},
): Promise<ResourceList> {
  const dbOverride = arg && typeof (arg as { prepare?: unknown }).prepare === "function"
    ? arg as Awaited<ReturnType<typeof getDb>> : undefined;
  const opts: ListResourcesOpts = dbOverride ? optsArg : (arg as ListResourcesOpts) ?? {};
  const db = dbOverride ?? (await getDb());
  const pageSize = clampLimit(opts.page_size, { default: 25, max: 100 });
  const q = (opts.q ?? opts.search ?? "").trim().toLowerCase().replace(/[%_]/g, "");
  const only = RESOURCE_KINDS.includes(opts.group as ResourceKind)
    ? opts.group as ResourceKind : null;
  const kinds = only ? [only] : RESOURCE_KINDS;
  const loadGroup = async (kind: ResourceKind) => {
    const g = GROUP_QUERIES[kind];
    const searchSql = q ? ` AND LOWER(${g.title}) LIKE ?` : "";
    const binds: unknown[] = q ? [COMMUNITY_ID, `%${q}%`] : [COMMUNITY_ID];
    const totalRow = await db
      .prepare(`SELECT COUNT(*) AS n FROM ${g.from}${searchSql}`)
      .bind(...binds).first<{ n: number }>();
    const total = totalRow?.n ?? 0;
    const meta = pageMeta(total, only ? opts.page : opts.pages?.[kind], pageSize);
    const rows = await db
      .prepare(`SELECT ${g.select} FROM ${g.from}${searchSql}
        ORDER BY ${g.order} LIMIT ? OFFSET ?`)
      .bind(...binds, pageSize, meta.offset).all<any>();
    return {
      kind,
      rows: (rows.results ?? []).map((r) => resourceGateRow(kind, r)),
      meta: { total, page: meta.page, pages: meta.pages, page_size: pageSize },
    };
  };
  const [loaded, benefits] = await Promise.all([
    Promise.all(kinds.map(loadGroup)),
    planBenefits(db),
  ]);
  return {
    resources: loaded.flatMap((g) => g.rows),
    benefits,
    groups: Object.fromEntries(loaded.map((g) => [g.kind, g.meta])),
    group: only,
  };
}

export interface ResourceGateInput {
  gate_tier?: GateTier | null;
  gate_level?: number;
  gate_read_only?: boolean;
}

/** Set one resource's gate. Module/lesson/post accept gate_tier null
 *  (inherit). gate_tier is the one stored audience (D6). */
let gateBulkDepth = 0;
async function purgeBenefits(): Promise<void> {
  if (gateBulkDepth === 0)
    await purgeShared(["plan-benefits"]).catch(() => {});
}

export async function setResourceGate(
  kind: ResourceKind, id: string, input: ResourceGateInput, actor = "admin", reason = "",
): Promise<ResourceGateRow> {
  const db = await getDb();
  const table = TABLES[kind];
  const row = await db.prepare(
    `SELECT id FROM ${table} WHERE id = ? AND community_id = ?${kind === "category" ? " AND kind = 'feed'" : ""}`,
  ).bind(id, COMMUNITY_ID).first<{ id: string }>();
  if (!row) throw new Error(`${kind} not found`);
  const level = Math.min(9, Math.max(0, Math.floor(input.gate_level ?? 0)));
  if (kind === "course" || kind === "module" || kind === "lesson") {
    const gate = normalizeGateInput(kind, {
      gate_tier: input.gate_tier ?? undefined, gate_level: level,
      gate_mode: input.gate_tier === null ? "inherit" : "custom",
    });
    if (kind === "course") {
      await db.prepare(
        "UPDATE community_courses SET gate_tier = ?, gate_level = ?, gate_mode = 'custom' WHERE id = ?",
      ).bind(gate.gate_tier, gate.gate_level, id).run();
    } else {
      await db.prepare(`UPDATE ${table} SET gate_tier = ?, gate_level = ?, gate_mode = ? WHERE id = ?`)
        .bind(gate.gate_tier, gate.gate_level, gate.gate_mode, id).run();
    }
    await logAdmin(actor, "gate.set", `${kind}:${id}`,
      gate.gate_mode === "inherit" ? "inherit" : `${gate.gate_tier} level ${gate.gate_level}`, reason);
    await purgeBenefits();
    return { kind, id, title: "", gate_tier: gate.gate_tier, gate_level: gate.gate_level, gate_mode: gate.gate_mode };
  }
  if (kind === "quest" || kind === "event") {
    const tier = input.gate_tier ?? "member";
    await db.prepare(
      `UPDATE ${table} SET gate_tier = ?, gate_level = ? WHERE id = ?`,
    ).bind(tier, level, id).run();
    await logAdmin(actor, "gate.set", `${kind}:${id}`, `${tier} level ${level}`, reason);
    await purgeBenefits();
    return { kind, id, title: "", gate_tier: tier, gate_level: level, gate_mode: "custom" };
  }
  if (kind === "category") {
    const tier = input.gate_tier ?? "free";
    await db.prepare(
      "UPDATE community_categories SET gate_tier = ?, gate_level = ?, gate_read_only = ? WHERE id = ? AND kind = 'feed'",
    ).bind(tier, level, input.gate_read_only ? 1 : 0, id).run();
    await logAdmin(actor, "gate.set", `category:${id}`,
      `${tier} level ${level}${input.gate_read_only ? " read-only" : ""}`, reason);
    await purgeBenefits();
    return { kind, id, title: "", gate_tier: tier, gate_level: level, read_only: !!input.gate_read_only };
  }
  // post: null audience = inherit category gate.
  await db.prepare("UPDATE community_posts SET gate_tier = ?, gate_level = ? WHERE id = ?")
    .bind(input.gate_tier ?? null, input.gate_tier ? level : 0, id).run();
  await logAdmin(actor, "gate.set", `post:${id}`,
    input.gate_tier ? `${input.gate_tier} level ${level}` : "inherit category", reason);
  await purgeBenefits();
  return { kind, id, title: "", gate_tier: input.gate_tier ?? null, gate_level: level };
}

/** Bulk apply one gate to many resources (matrix selection). */
export async function bulkSetResourceGate(
  items: { kind: ResourceKind; id: string }[], input: ResourceGateInput, actor = "admin", reason = "",
): Promise<{ count: number }> {
  let count = 0;
  gateBulkDepth++;
  try {
    for (const item of items.slice(0, 500)) {
      await setResourceGate(item.kind, item.id, input, actor, reason);
      count++;
    }
  } finally {
    gateBulkDepth--;
  }
  await purgeBenefits();
  return { count };
}

/** Derived benefits only (Plans/checkout pages). ONE door
 *  (planBenefits) + shared cache TTL 300s, purged on gate/quota
 *  change. Counts come from 7 small per-kind bucket queries + 1
 *  quota query, merged in code: the previous single 7-branch
 *  compound SELECT (+ quota CTE) is rejected by D1
 *  live ("too many terms in compound SELECT", proven 2026-12-20)
 *  even though local SQLite accepts it. Bucket semantics replicate
 *  resourceGateRow + derivedBenefits exactly (custom-only
 *  module/lesson, parent-rank skip, post stricter-of + stored-null
 *  skip (no recent-200 cap), past-event skip, published-only);
 *  names stay empty because no benefit surface reads them
 *  (counts/levelGated/experience only). listResources() remains
 *  the Manage matrix door. */
// Rank SQL generated by the gate owner (rules.gateTierRankSql,
// Kontrak E) for the per-kind buckets below — no local mirror.
const AUDIENCE_RANK_SQL = gateTierRankSql;
export async function planBenefits(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<Record<TierSlot, DerivedBenefits>> {
  if (dbOverride) return loadPlanBenefits(dbOverride);
  return sharedCached("plan-benefits", () => loadPlanBenefits());
}
type BenefitBucket = { rank: number | null; n: number | null; level_gated: number | null };
async function loadPlanBenefits(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<Record<TierSlot, DerivedBenefits>> {
  const db = dbOverride ?? (await getDb());
  const now = new Date().toISOString();
  // One small GROUP BY rank query per kind (see door comment above):
  // same WHERE/rank expressions as the old compound SELECT, so the
  // buckets merged below are identical; only the statement shape
  // changed, to stay inside D1's compound-SELECT term limit.
  const bucket = (rankSql: string, levelSql: string, fromWhere: string) =>
    `SELECT ${rankSql} AS rank, COUNT(*) AS n,
            MAX(${levelSql} > 1) AS level_gated
       FROM ${fromWhere} GROUP BY rank`;
  const queries: { kind: ResourceKind; sql: string; binds: unknown[] }[] = [
    { kind: "course", binds: [COMMUNITY_ID], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')"), "COALESCE(gate_level, 0)",
      `community_courses
        WHERE community_id = ? AND status = 'published'
          AND COALESCE(gate_mode, 'custom') != 'inherit'`) },
    { kind: "module", binds: [COMMUNITY_ID], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')"), "COALESCE(m.gate_level, 0)",
      `community_modules m
        JOIN community_courses c ON c.id = m.course_id
        WHERE m.community_id = ? AND c.status = 'published'
          AND COALESCE(m.gate_mode, 'custom') != 'inherit'
          AND ${AUDIENCE_RANK_SQL("COALESCE(c.gate_tier, 'member')")}
              < ${AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')")}`) },
    { kind: "lesson", binds: [COMMUNITY_ID], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(l.gate_tier, 'member')"), "COALESCE(l.gate_level, 0)",
      `community_lessons l
        JOIN community_courses c ON c.id = l.course_id
        LEFT JOIN community_modules m ON m.id = l.module_id
        WHERE l.community_id = ? AND c.status = 'published'
          AND COALESCE(l.gate_mode, 'custom') != 'inherit'
          AND (CASE WHEN m.id IS NOT NULL
                      AND COALESCE(m.gate_mode, 'custom') = 'custom'
                    THEN ${AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')")}
                    ELSE ${AUDIENCE_RANK_SQL("COALESCE(c.gate_tier, 'member')")} END)
              < ${AUDIENCE_RANK_SQL("COALESCE(l.gate_tier, 'member')")}`) },
    { kind: "quest", binds: [COMMUNITY_ID], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')"), "COALESCE(gate_level, 0)",
      `community_quests
        WHERE community_id = ? AND status = 'published'`) },
    { kind: "event", binds: [COMMUNITY_ID, now], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')"), "COALESCE(gate_level, 0)",
      `community_events
        WHERE community_id = ? AND status = 'published'
          AND (ends_at IS NULL OR ends_at > ?)`) },
    { kind: "category", binds: [COMMUNITY_ID], sql: bucket(
      AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'free')"), "COALESCE(gate_level, 0)",
      `community_categories WHERE community_id = ? AND kind = 'feed'`) },
    { kind: "post", binds: [COMMUNITY_ID], sql: bucket(
      `MAX(${AUDIENCE_RANK_SQL("p.gate_tier")}, ${AUDIENCE_RANK_SQL("c.gate_tier")})`,
      "COALESCE(p.gate_level, 0)",
      `community_posts p
        LEFT JOIN community_categories c ON c.id = p.category_id
        WHERE p.community_id = ? AND p.status = 'published'
          AND p.deleted_at IS NULL AND p.gate_tier IS NOT NULL`) },
  ];
  const [bucketRows, quota, cadenceRows] = await Promise.all([
    Promise.all(queries.map(async (q) => {
      const rows = await db.prepare(q.sql).bind(...q.binds).all<BenefitBucket>();
      return (rows.results ?? []).map((r) => ({ kind: q.kind, ...r }));
    })),
    db.prepare(
      "SELECT quota_standard, quota_premium, quota_vip FROM community WHERE id = ?",
    ).bind(COMMUNITY_ID).first<TierQuotas>(),
    db.prepare(
      "SELECT slot, recap_cadence FROM community_tiers WHERE community_id = ?",
    ).bind(COMMUNITY_ID).all<{ slot: string; recap_cadence: string }>()
      .catch(() => ({ results: [] as { slot: string; recap_cadence: string }[] })),
  ]);
  const rows = bucketRows.flat();
  const kinds: ResourceKind[] = ["course", "module", "lesson", "quest", "event", "category", "post"];
  const out = {} as Record<TierSlot, DerivedBenefits>;
  for (const [slot, maxRank] of [["standard", 1], ["premium", 2], ["vip", 3]] as const) {
    const counts = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<ResourceKind, number>;
    const names = Object.fromEntries(kinds.map((k) => [k, [] as string[]])) as Record<ResourceKind, string[]>;
    const levelGated = Object.fromEntries(kinds.map((k) => [k, false])) as Record<ResourceKind, boolean>;
    for (const r of rows) {
      if (!r.kind || r.rank === null || r.rank > maxRank) continue;
      counts[r.kind] += r.n ?? 0;
      if (r.level_gated) levelGated[r.kind] = true;
    }
    out[slot] = { counts, names, levelGated, experience: [] };
  }
  const extra = tierExperienceBenefits(quota ?? {});
  for (const slot of ["standard", "premium", "vip"] as const)
    out[slot].experience = extra[slot];
  for (const r of cadenceRows.results ?? [])
    if (r.slot in out)
      out[r.slot as TierSlot].recapCadence = parseRecapCadence(r.recap_cadence);
  return out;
}
