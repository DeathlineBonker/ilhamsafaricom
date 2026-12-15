// Resource x tier matrix data door (v17): every gated resource in one
// list with its unified gate {audience, level}, set/bulk-set without
// opening each resource, and plan benefits derived from real gates.
import { COMMUNITY_ID } from "./constants";
import {
  derivedBenefits, gateForResource, normalizeGateInput, requiredTierForGate,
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

export async function listResources(): Promise<ResourceList> {
  const db = await getDb();
  const [courses, modules, lessons, quests, events, categories, posts, quotaRow] = await Promise.all([
    db.prepare(`SELECT id, title, gate_tier, gate_level, gate_mode, status FROM community_courses
      WHERE community_id = ? ORDER BY sort_order, created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT m.id, m.title, m.gate_tier, m.gate_level, m.gate_mode, c.status, c.gate_tier AS parent_gate_tier
      FROM community_modules m JOIN community_courses c ON c.id = m.course_id
      WHERE m.community_id = ? ORDER BY m.sort_order, m.created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT l.id, l.title, l.gate_tier, l.gate_level, l.gate_mode, c.status, c.gate_tier AS parent_gate_tier
      FROM community_lessons l JOIN community_courses c ON c.id = l.course_id
      WHERE l.community_id = ? ORDER BY l.sort_order, l.created_at`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT id, title, gate_tier, gate_level, required_tier, status FROM community_quests
      WHERE community_id = ? ORDER BY created_at DESC`).bind(COMMUNITY_ID).all<any>(),
    db.prepare(`SELECT id, title, gate_tier, gate_level, required_tier, status, ends_at FROM community_events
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
    (list ?? []).map((r) => ({
      kind, id: r.id, title: r.title,
      gate_tier: kind === "post" ? (r.gate_tier ?? r.category_gate_tier ?? "free")
        : (r.gate_tier ?? gateForResource(r).tier),
      gate_level: kind === "post" && !r.gate_tier ? (r.category_gate_level ?? 0) : (r.gate_level ?? 0),
      gate_mode: r.gate_mode ?? "custom",
      read_only: kind === "category" ? r.gate_read_only === 1 : undefined,
      status: r.status ?? "published", ends_at: r.ends_at ?? null, parent_gate_tier: r.parent_gate_tier ?? null,
      // Raw stored gate (null = inherit) so the matrix can show it.
      ...(kind === "post" || kind === "module" || kind === "lesson"
        ? { stored_gate_tier: r.gate_tier ?? null } : {}),
    } as ResourceGateRow));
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
    benefits[slot].lines.push(...extra[slot]);
  return { resources, benefits };
}

export interface ResourceGateInput {
  gate_tier?: GateTier | null;
  gate_level?: number;
  gate_read_only?: boolean;
}

/** Set one resource's gate. Module/lesson/post accept gate_tier null
 *  (inherit). required_tier mirrors stay truthful for legacy filters. */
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
        "UPDATE community_courses SET gate_tier = ?, gate_level = ?, gate_mode = 'custom', required_tier = ? WHERE id = ?",
      ).bind(gate.gate_tier, gate.gate_level, requiredTierForGate(gate.gate_tier), id).run();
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
      `UPDATE ${table} SET gate_tier = ?, gate_level = ?, required_tier = ? WHERE id = ?`,
    ).bind(tier, level, requiredTierForGate(tier), id).run();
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
