// Resource x tier matrix data door (v17): every gated resource in one
// list with its unified gate {audience, level}, set/bulk-set without
// opening each resource, and plan benefits derived from real gates.
import { COMMUNITY_ID } from "./constants";
import {
  derivedBenefits, effectiveGate, gateForResource, normalizeGateInput, postGate,
  type DerivedBenefits, type GateTier, type ResourceGateRow, type ResourceKind,
  type TierSlot,
} from "./rules";
import { getDb, logAdmin } from "./store";
import { purgeShared, sharedCached } from "./shared-cache";
import { tierExperienceBenefits, type TierQuotas } from "./tier-experience";

const TABLES: Record<ResourceKind, string> = {
  course: "community_courses", module: "community_modules", lesson: "community_lessons",
  quest: "community_quests", event: "community_events", category: "community_categories",
  post: "community_posts",
};

export interface ResourceList { resources: ResourceGateRow[]; benefits: Record<TierSlot, DerivedBenefits> }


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

export async function listResources(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<ResourceList> {
  const db = dbOverride ?? (await getDb());
  const [courses, modules, lessons, quests, events, categories, posts, quotaRow] = await Promise.all([
    db.prepare(`SELECT id, title, gate_tier, gate_level, gate_mode, status FROM community_courses
      WHERE community_id = ? ORDER BY sort_order, created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT m.id, m.title, m.gate_tier, m.gate_level, m.gate_mode, c.status,
        c.gate_tier AS course_gate_tier, c.gate_level AS course_gate_level, c.gate_mode AS course_gate_mode
      FROM community_modules m JOIN community_courses c ON c.id = m.course_id
      WHERE m.community_id = ? ORDER BY m.sort_order, m.created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT l.id, l.title, l.gate_tier, l.gate_level, l.gate_mode, c.status,
        c.gate_tier AS course_gate_tier, c.gate_level AS course_gate_level, c.gate_mode AS course_gate_mode,
        m.gate_tier AS module_gate_tier, m.gate_level AS module_gate_level, m.gate_mode AS module_gate_mode,
        l.module_id AS module_id
      FROM community_lessons l JOIN community_courses c ON c.id = l.course_id
      LEFT JOIN community_modules m ON m.id = l.module_id
      WHERE l.community_id = ? ORDER BY l.sort_order, l.created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT id, title, gate_tier, gate_level, status FROM community_quests
      WHERE community_id = ? ORDER BY created_at DESC`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT id, title, gate_tier, gate_level, status, ends_at FROM community_events
      WHERE community_id = ? ORDER BY starts_at DESC`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT id, label AS title, gate_tier, gate_level, gate_read_only
      FROM community_categories WHERE community_id = ? ORDER BY sort_order, label`)
      .bind(COMMUNITY_ID).all<any>(),
    // Posts: most recent 200 published (matrix is for scope-setting,
    // not an archive browser); older posts keep their gate as set.
    db.prepare(`SELECT p.id, p.title, p.gate_tier, p.gate_level, p.status,
        c.gate_tier AS category_gate_tier, c.gate_level AS category_gate_level
      FROM community_posts p LEFT JOIN community_categories c ON c.id = p.category_id
      WHERE p.community_id = ? AND p.status = 'published' AND p.deleted_at IS NULL
      ORDER BY p.created_at DESC LIMIT 200`).bind(COMMUNITY_ID).all<any>(),
    // Stage 4: quota config drives the derived quota/priority lines.
    db.prepare("SELECT quota_standard, quota_premium, quota_vip FROM community WHERE id = ?")
      .bind(COMMUNITY_ID).first<TierQuotas>().catch(() => null),
  ]);
  const rows = (kind: ResourceKind, list: any[] | undefined): ResourceGateRow[] =>
    (list ?? []).map((r) => resourceGateRow(kind, r));
  const resources = [
    ...rows("course", courses.results), ...rows("module", modules.results),
    ...rows("lesson", lessons.results), ...rows("quest", quests.results),
    ...rows("event", events.results), ...rows("category", categories.results),
    ...rows("post", posts.results),
  ];
  // Benefits promise only published resources (categories always live).
  const promised = resources.filter((r) => r.kind === "category" || r.status === "published");
  const benefits = derivedBenefits(promised);
  // Stage 4 honest lines from the real quota/priority behaviour —
  // derived here so Plans, checkout, and the Access matrix all agree.
  const extra = tierExperienceBenefits(quotaRow ?? {});
  for (const slot of ["standard", "premium", "vip"] as const)
    benefits[slot].experience = extra[slot];
  return { resources, benefits };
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
  const row = await db.prepare(`SELECT id FROM ${table} WHERE id = ? AND community_id = ?`)
    .bind(id, COMMUNITY_ID).first<{ id: string }>();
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
      "UPDATE community_categories SET gate_tier = ?, gate_level = ?, gate_read_only = ? WHERE id = ?",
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

/** Derived benefits only (Plans/checkout pages). Kontrak B: ONE
 *  aggregate statement (kind x audience-rank buckets) + shared
 *  cache TTL 300s, purged on gate/quota change. Previously this
 *  ran listResources(): 8 unbounded queries reading every
 *  course/module/lesson/quest/event/category/post row into JS to
 *  count them. Bucket semantics replicate resourceGateRow +
 *  derivedBenefits exactly (custom-only module/lesson, parent-rank
 *  skip, post stricter-of + stored-null skip + recent-200 cap,
 *  past-event skip, published-only); names stay empty because no
 *  benefit surface reads them (counts/levelGated/experience only).
 *  listResources() remains the Manage matrix door. */
// SQL mirror of rules.audienceRank (free 0, member/standard 1,
// premium 2, vip 3) for the aggregate buckets below.
const AUDIENCE_RANK_SQL = (col: string) =>
  `(CASE WHEN ${col} = 'vip' THEN 3 WHEN ${col} = 'premium' THEN 2
         WHEN ${col} = 'free' OR ${col} IS NULL THEN 0 ELSE 1 END)`;
export async function planBenefits(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<Record<TierSlot, DerivedBenefits>> {
  if (dbOverride) return loadPlanBenefits(dbOverride);
  return sharedCached("plan-benefits", () => loadPlanBenefits());
}
async function loadPlanBenefits(
  dbOverride?: Awaited<ReturnType<typeof getDb>>,
): Promise<Record<TierSlot, DerivedBenefits>> {
  const db = dbOverride ?? (await getDb());
  const now = new Date().toISOString();
  const rows = await db.prepare(
    `WITH buckets AS (
       SELECT kind, rank, COUNT(*) AS n, MAX(level > 1) AS level_gated FROM (
         SELECT 'course' AS kind,
                ${AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')")} AS rank,
                COALESCE(gate_level, 0) AS level
           FROM community_courses
          WHERE community_id = ? AND status = 'published'
            AND COALESCE(gate_mode, 'custom') != 'inherit'
         UNION ALL
         SELECT 'module',
                ${AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')")},
                COALESCE(m.gate_level, 0)
           FROM community_modules m
           JOIN community_courses c ON c.id = m.course_id
          WHERE m.community_id = ? AND c.status = 'published'
            AND COALESCE(m.gate_mode, 'custom') != 'inherit'
            AND ${AUDIENCE_RANK_SQL("COALESCE(c.gate_tier, 'member')")}
                < ${AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')")}
         UNION ALL
         SELECT 'lesson',
                ${AUDIENCE_RANK_SQL("COALESCE(l.gate_tier, 'member')")},
                COALESCE(l.gate_level, 0)
           FROM community_lessons l
           JOIN community_courses c ON c.id = l.course_id
           LEFT JOIN community_modules m ON m.id = l.module_id
          WHERE l.community_id = ? AND c.status = 'published'
            AND COALESCE(l.gate_mode, 'custom') != 'inherit'
            AND (CASE WHEN m.id IS NOT NULL
                        AND COALESCE(m.gate_mode, 'custom') = 'custom'
                      THEN ${AUDIENCE_RANK_SQL("COALESCE(m.gate_tier, 'member')")}
                      ELSE ${AUDIENCE_RANK_SQL("COALESCE(c.gate_tier, 'member')")} END)
                < ${AUDIENCE_RANK_SQL("COALESCE(l.gate_tier, 'member')")}
         UNION ALL
         SELECT 'quest', ${AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')")},
                COALESCE(gate_level, 0)
           FROM community_quests
          WHERE community_id = ? AND status = 'published'
         UNION ALL
         SELECT 'event', ${AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'member')")},
                COALESCE(gate_level, 0)
           FROM community_events
          WHERE community_id = ? AND status = 'published'
            AND (ends_at IS NULL OR ends_at > ?)
         UNION ALL
         SELECT 'category', ${AUDIENCE_RANK_SQL("COALESCE(gate_tier, 'free')")},
                COALESCE(gate_level, 0)
           FROM community_categories WHERE community_id = ?
         UNION ALL
         SELECT 'post',
                MAX(${AUDIENCE_RANK_SQL("p.gate_tier")}, ${AUDIENCE_RANK_SQL("c.gate_tier")}),
                COALESCE(p.gate_level, 0)
           FROM (SELECT * FROM community_posts
                  WHERE community_id = ? AND status = 'published'
                    AND deleted_at IS NULL
                  ORDER BY created_at DESC LIMIT 200) p
           LEFT JOIN community_categories c ON c.id = p.category_id
          WHERE p.gate_tier IS NOT NULL
       ) GROUP BY kind, rank
     ), quota AS (
       SELECT quota_standard, quota_premium, quota_vip
         FROM community WHERE id = ?
     )
     SELECT b.kind, b.rank, b.n, b.level_gated,
            q.quota_standard, q.quota_premium, q.quota_vip
       FROM quota q LEFT JOIN buckets b ON 1 = 1`,
  ).bind(COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID,
    COMMUNITY_ID, now, COMMUNITY_ID, COMMUNITY_ID, COMMUNITY_ID)
    .all<{ kind: ResourceKind | null; rank: number | null; n: number | null;
      level_gated: number | null } & TierQuotas>();
  const kinds: ResourceKind[] = ["course", "module", "lesson", "quest", "event", "category", "post"];
  const out = {} as Record<TierSlot, DerivedBenefits>;
  for (const [slot, maxRank] of [["standard", 1], ["premium", 2], ["vip", 3]] as const) {
    const counts = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<ResourceKind, number>;
    const names = Object.fromEntries(kinds.map((k) => [k, [] as string[]])) as Record<ResourceKind, string[]>;
    const levelGated = Object.fromEntries(kinds.map((k) => [k, false])) as Record<ResourceKind, boolean>;
    for (const r of rows.results ?? []) {
      if (!r.kind || r.rank === null || r.rank > maxRank) continue;
      counts[r.kind] += r.n ?? 0;
      if (r.level_gated) levelGated[r.kind] = true;
    }
    out[slot] = { counts, names, levelGated, experience: [] };
  }
  const extra = tierExperienceBenefits(rows.results?.[0] ?? {});
  for (const slot of ["standard", "premium", "vip"] as const)
    out[slot].experience = extra[slot];
  return out;
}
