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

export async function listResources(): Promise<ResourceList> {
  const db = await getDb();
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
    return { kind, id, title: "", gate_tier: gate.gate_tier, gate_level: gate.gate_level, gate_mode: gate.gate_mode };
  }
  if (kind === "quest" || kind === "event") {
    const tier = input.gate_tier ?? "member";
    await db.prepare(
      `UPDATE ${table} SET gate_tier = ?, gate_level = ? WHERE id = ?`,
    ).bind(tier, level, id).run();
    await logAdmin(actor, "gate.set", `${kind}:${id}`, `${tier} level ${level}`, reason);
    return { kind, id, title: "", gate_tier: tier, gate_level: level, gate_mode: "custom" };
  }
  if (kind === "category") {
    const tier = input.gate_tier ?? "free";
    await db.prepare(
      "UPDATE community_categories SET gate_tier = ?, gate_level = ?, gate_read_only = ? WHERE id = ?",
    ).bind(tier, level, input.gate_read_only ? 1 : 0, id).run();
    await logAdmin(actor, "gate.set", `category:${id}`,
      `${tier} level ${level}${input.gate_read_only ? " read-only" : ""}`, reason);
    return { kind, id, title: "", gate_tier: tier, gate_level: level, read_only: !!input.gate_read_only };
  }
  // post: null audience = inherit category gate.
  await db.prepare("UPDATE community_posts SET gate_tier = ?, gate_level = ? WHERE id = ?")
    .bind(input.gate_tier ?? null, input.gate_tier ? level : 0, id).run();
  await logAdmin(actor, "gate.set", `post:${id}`,
    input.gate_tier ? `${input.gate_tier} level ${level}` : "inherit category", reason);
  return { kind, id, title: "", gate_tier: input.gate_tier ?? null, gate_level: level };
}

/** Bulk apply one gate to many resources (matrix selection). */
export async function bulkSetResourceGate(
  items: { kind: ResourceKind; id: string }[], input: ResourceGateInput, actor = "admin", reason = "",
): Promise<{ count: number }> {
  let count = 0;
  for (const item of items.slice(0, 500)) {
    await setResourceGate(item.kind, item.id, input, actor, reason);
    count++;
  }
  return { count };
}

/** Derived benefits only (Plans/checkout pages). */
export async function planBenefits(): Promise<Record<TierSlot, DerivedBenefits>> {
  return (await listResources()).benefits;
}
