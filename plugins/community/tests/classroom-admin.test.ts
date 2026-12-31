// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { courseAdminWhere, escapeLike, fractionalOrder } from "../src/classroom";
import { pageMeta } from "../../../src/lib/pagination";

describe("courseAdminWhere", () => {
  test("search covers title+description, escaped", () => {
    const { where, binds } = courseAdminWhere({ search: " 50%_off " });
    expect(where).toContain("LOWER(c.title) LIKE ?");
    expect(where).toContain("LOWER(c.description) LIKE ?");
    expect(binds[1]).toBe("%50\\%\\_off%");
    expect(binds[2]).toBe("%50\\%\\_off%");
  });
  test("status and tier filters", () => {
    const { where, binds } = courseAdminWhere({ status: "draft", tier: "vip" });
    expect(where).toContain("c.status = ?");
    expect(where).toContain("c.gate_tier = ?");
    expect(binds).toEqual([binds[0], "draft", "vip"]);
  });
  test("empty query is community only", () => {
    const { where, binds } = courseAdminWhere({});
    expect(where).toBe("c.community_id = ?");
    expect(binds).toHaveLength(1);
  });
  test("topic_id filters server-side via course-topic assignments", () => {
    // Fase 2: the topic filter lives in the WHERE clause (one
    // taxonomy, kind='course'), so total/pagination count the
    // filtered set — never a per-page client filter.
    const { where, binds } = courseAdminWhere({ topic_id: "topic-1" });
    expect(where).toContain("EXISTS (SELECT 1 FROM community_category_assignments a");
    expect(where).toContain("cat.kind = 'course'");
    expect(where).toContain("a.target_kind = 'course'");
    expect(where).toContain("a.target_id = c.id AND a.category_id = ?");
    expect(binds).toEqual([binds[0], "topic-1"]);
    // Composes with status/tier; topic bind stays last.
    const combo = courseAdminWhere(
      { status: "draft", tier: "vip", topic_id: "topic-1" });
    expect(combo.where).toContain("c.status = ?");
    expect(combo.where).toContain("c.gate_tier = ?");
    expect(combo.binds).toEqual([combo.binds[0], "draft", "vip", "topic-1"]);
  });
});

// Pagination phase 3: clampPage deleted; the one helper (pageMeta)
// owns clamping for classroom lists too.
describe("pageMeta (classroom paging)", () => {
  test("clamps into range", () => {
    expect(pageMeta(1000, 1, 25)).toMatchObject({ page: 1, pages: 40, offset: 0, hasNext: true, hasPrev: false });
    expect(pageMeta(1000, 999, 25)).toMatchObject({ page: 40, pages: 40, offset: 975, hasNext: false, hasPrev: true });
    expect(pageMeta(0, 5, 25)).toMatchObject({ page: 1, pages: 1, total: 0, offset: 0 });
    expect(pageMeta(26, 2, 25)).toMatchObject({ page: 2, pages: 2, offset: 25 });
    expect(pageMeta(26, 0, 25).page).toBe(1);
  });
});

describe("fractionalOrder", () => {
  test("midpoint and open ends", () => {
    expect(fractionalOrder(0, 1024)).toBe(512);
    expect(fractionalOrder(null, 1024)).toBe(0);
    expect(fractionalOrder(1024, null)).toBe(2048);
    expect(fractionalOrder(null, null)).toBe(0);
  });
  test("exhausted gap signals renormalize", () => {
    expect(fractionalOrder(1, 1)).toBeNull();
    expect(fractionalOrder(1, 1 + 1e-9)).toBeNull();
  });
});

describe("escapeLike", () => {
  test("escapes wildcards and backslash", () => {
    expect(escapeLike("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });
});

import { gateSetDetail } from "../src/classroom";
import {
  classroomInputSchema, effectiveGateWithSource, gateDiffersFromParent,
  normalizeGateInput,
  tierSlotForGate,
} from "../src/rules";
import { canSetGate, canViewGates, capabilitiesFor } from "../src/admin-team";

describe("gate.set normalization (Stage 2)", () => {
  test("course is always custom; standard alias maps to member", () => {
    expect(normalizeGateInput("course", { gate_mode: "inherit", gate_tier: "free" }))
      .toEqual({ gate_tier: "free", gate_level: 0, gate_mode: "custom" });
    expect(normalizeGateInput("course", { gate_tier: "standard", gate_level: 2 }))
      .toEqual({ gate_tier: "member", gate_level: 2, gate_mode: "custom" });
    expect(normalizeGateInput("course", {}).gate_tier).toBe("member");
  });
  test("inheritance reset clears tier and level", () => {
    expect(normalizeGateInput("lesson", { gate_mode: "inherit", gate_tier: "vip", gate_level: 9 }))
      .toEqual({ gate_tier: null, gate_level: 0, gate_mode: "inherit" });
    expect(normalizeGateInput("module", { gate_mode: "custom", gate_tier: "premium", gate_level: 3 }))
      .toEqual({ gate_tier: "premium", gate_level: 3, gate_mode: "custom" });
  });
  test("level clamps to 0-9", () => {
    expect(normalizeGateInput("lesson", { gate_tier: "vip", gate_level: 42 }).gate_level).toBe(9);
    expect(normalizeGateInput("lesson", { gate_tier: "vip", gate_level: -3 }).gate_level).toBe(0);
  });
  test("tierSlotForGate (badge/filter slot)", () => {
    expect(tierSlotForGate("free")).toBe("standard");
    expect(tierSlotForGate("member")).toBe("standard");
    expect(tierSlotForGate("premium")).toBe("premium");
    expect(tierSlotForGate("vip")).toBe("vip");
    expect(tierSlotForGate(null)).toBe("standard");
  });
});

describe("gate.set permission + schema", () => {
  test("owner only sets gates; staff may view (capability truth C2)", () => {
    const actor = (role: number, isOwner = false) =>
      ({ userId: "u", role, isOwner, moderatorCategories: [] });
    expect(canSetGate(actor(10))).toBe(false);
    expect(canSetGate(actor(20))).toBe(false);
    expect(canSetGate(actor(50))).toBe(false);
    expect(canSetGate(actor(50, true))).toBe(true);
    expect(canViewGates(actor(10))).toBe(false);
    expect(canViewGates(actor(20))).toBe(true);
    expect(capabilitiesFor(actor(20))).toEqual(
      { canSetGate: false, canViewGates: true, canExportPii: false, canManageClassroom: false, canManageQuests: false, canReviewQuests: true, canPaymentDesk: true, canPaymentRefund: false, canCashierSettings: false, canBroadcast: false, canBanPermanent: true });
    // §9.2/§9.3: an assigned moderator neither broadcasts nor bans
    // permanently (7-day category ban only).
    const mod = { userId: "u", role: 10, isOwner: false, moderatorCategories: ["cat1"] };
    expect(capabilitiesFor(mod).canBroadcast).toBe(false);
    expect(capabilitiesFor(mod).canBanPermanent).toBe(false);
    expect(capabilitiesFor(actor(40)).canManageClassroom).toBe(true);
  });
  test("schema accepts gate.set, rejects bad tier/level", () => {
    const ok = classroomInputSchema.parse({
      action: "gate.set", target: "module", target_id: "m1",
      gate_tier: "premium", gate_level: 3, gate_mode: "custom", apply_to_children: true,
    });
    expect(ok.gate_tier).toBe("premium");
    expect(() => classroomInputSchema.parse({
      action: "gate.set", target: "lesson", target_id: "l1", gate_level: 10,
    })).toThrow();
    expect(() => classroomInputSchema.parse({
      action: "gate.set", target: "lesson", target_id: "l1", gate_tier: "gold",
    })).toThrow();
  });
});

describe("effective gate source label + audit detail", () => {
  const course = { gate_tier: "premium", gate_level: 3, gate_mode: "custom" };
  const inherit = { gate_tier: null, gate_level: 0, gate_mode: "inherit" };
  test("source index names the ancestor the gate came from", () => {
    expect(effectiveGateWithSource([course, inherit, inherit]))
      .toEqual({ tier: "premium", level: 3, sourceIndex: 0 }); // from course
    expect(effectiveGateWithSource([course,
      { gate_tier: "vip", gate_level: 0, gate_mode: "custom" }, inherit]).sourceIndex).toBe(1);
    expect(effectiveGateWithSource([course, inherit,
      { gate_tier: "free", gate_level: 0, gate_mode: "custom" }]).sourceIndex).toBe(2);
  });
  test("audit detail is human-readable", () => {
    expect(gateSetDetail("module",
      { gate_tier: "premium", gate_level: 3, gate_mode: "custom" }, 4))
      .toBe("module gate -> Premium · Level 3 (+4 lessons)");
    expect(gateSetDetail("lesson",
      { gate_tier: null, gate_level: 0, gate_mode: "inherit" }))
      .toBe("lesson gate -> inherit");
  });
});

// Phase B outline tree (shadcn sidebar-11 + Circle/Teachable):
// presentation changed, behaviour did not. Source assertions pin
// reachability/order/caps, not exact classes or sentences.
describe("curriculum outline behaviour", () => {
  const tab = readFileSync(
    new URL("../src/admin/ClassroomTab.tsx", import.meta.url), "utf8");
  const win = readFileSync(
    new URL("../src/admin/window.tsx", import.meta.url), "utf8");
  // One reachability assertion per behaviour (Kontrak I ratchet:
  // grouped markers, not one source-lock per string).
  const hasAll = (src: string, parts: string[]) =>
    parts.every((part) => src.includes(part));

  test("module and lesson stay reachable in the tree", () => {
    // Module = Collapsible folder row, lesson = child row that
    // opens the editor; ungrouped lessons keep their own group.
    expect(hasAll(tab, [
      "<TreeGroup",
      "Ungrouped lessons",
      "items.map(lessonRow)",
      "onClick={() => void openLesson(l)}",
    ])).toBe(true);
    expect(win.includes("CollapsibleTrigger")).toBe(true);
    expect(win.includes("border-l")).toBe(true); // guide line owns the indent
    // No card-in-card sections and no duplicate className bug.
    expect(tab).not.toContain('<section className="mt-4 rounded-lg');
    expect(tab).not.toContain("className={checkInputClass} className=");
  });

  test("quick-add and add-module are action rows, not open toolbars", () => {
    expect(hasAll(tab, [
      'label="Add lesson"',
      'label="Add module"',
    ])).toBe(true);
    // Click reveals the input (open state), Enter still creates.
    expect(hasAll(tab, [
      "openQuickAdd === moduleId",
      'action: "create-lesson"',
      'action: "create-module"',
    ])).toBe(true);
    // "+ Add module" sits below the whole outline (after the
    // ungrouped group), never as a toolbar above it.
    expect(tab.indexOf('label="Add module"'))
      .toBeGreaterThan(tab.indexOf("Ungrouped lessons"));
    expect(tab).not.toContain('htmlFor="classroom-new-module"');
  });

  test("order, drag and move-between-modules behaviour unchanged", () => {
    expect(hasAll(tab, [
      'arrangeProps("course", c.id)',
      'arrangeProps("module", m.id)',
      'arrangeProps("lesson", l.id)',
      'action: "reorder"',
      'action: "move-lesson-module"',
      "onGroupDrop",
    ])).toBe(true);
  });

  test("no silent cap: render limits always offer Show more", () => {
    expect(hasAll(tab, [
      "Show more modules (",
      "Show more lessons (",
      "moduleRenderLimit",
      "lessonRenderLimits",
    ])).toBe(true);
    // Arrange mode lifts the caps so reorder sees the full list.
    expect(tab).toContain("arrange ? Infinity");
  });

  test("gate badge only when it differs from the parent gate", () => {
    const course = { gate_tier: "premium", gate_level: 0, gate_mode: "custom" };
    const inherit = { gate_tier: null, gate_level: 0, gate_mode: "inherit" };
    const custom = (gate_tier: string, gate_level = 0) =>
      ({ gate_tier, gate_level, gate_mode: "custom" });
    // Behaviour of the one badge owner (rank + level, not strings):
    expect(gateDiffersFromParent([course])).toBe(false);
    expect(gateDiffersFromParent([course, inherit])).toBe(false);
    expect(gateDiffersFromParent([course, inherit, inherit])).toBe(false);
    expect(gateDiffersFromParent([course, custom("vip")])).toBe(true);
    expect(gateDiffersFromParent([course, custom("member")])).toBe(true);
    expect(gateDiffersFromParent([course, custom("premium", 2)])).toBe(true);
    expect(gateDiffersFromParent([course, custom("premium")])).toBe(false);
    // standard/member are one rank: alias alone never shows a badge.
    expect(gateDiffersFromParent(
      [custom("standard"), custom("member")])).toBe(false);
    expect(gateDiffersFromParent(
      [custom("member"), custom("standard", 1)])).toBe(true);
    // Both module and lesson rows ask the one helper; module gate
    // stays reachable via its row menu, lesson gate lives in the
    // lesson editor only (duplicate row control removed, Fase gate).
    expect(hasAll(tab, [
      "gateDiffersFromParent(chain)",
      "gateDiffersFromParent([selectedCourse, m])",
      ">Access gate</DropdownMenuItem>",
    ])).toBe(true);
  });

  test("outline never claims empty while detail is loading", () => {
    // EmptyState is behind the first-load flag for the selected
    // course; reloads after an action keep the loaded outline.
    expect(hasAll(tab, [
      "detailLoading && detailFor !== selectedCourse.id",
      '<Skeleton label="Loading modules and lessons…" />',
      "detailForRef.current !== courseId",
      "<EmptyState>No modules or lessons yet.</EmptyState>",
    ])).toBe(true);
    expect(tab.indexOf("Loading modules and lessons"))
      .toBeLessThan(tab.indexOf("No modules or lessons yet."));
  });

  test("topic filter is server-side; no per-page client filter", () => {
    // Fase 2: ClassroomTab sends topic_id to list-admin and
    // refetches when it changes; the returned page renders as-is.
    expect(hasAll(tab, [
      "topic_id: q.topic || undefined",
      "topic: topicFilter",
      "[search, statusFilter, tierFilter, topicFilter, page, loadCourses]",
      "{courses.map((c) => (",
    ])).toBe(true);
    // The old client-side topic filter (and its per-page empty
    // claim) is dead: filtering one page hid matches on others.
    expect(tab).not.toContain(
      ".filter((c) => !topicFilter || (c.topics ?? []).some((t) => t.id === topicFilter))");
    expect(tab).not.toContain("No courses with this topic on this page.");
  });

  test("text glyphs are lucide icons now", () => {
    for (const glyph of ["▸", "▾", "⠿", "‹", "›", "↑", "↓"]) {
      expect(tab).not.toContain(glyph);
      expect(win).not.toContain(glyph);
    }
    expect(hasAll(win, [
      "GripVertical",
      "ChevronRight",
    ])).toBe(true);
    expect(tab).toContain("ChevronLeft");
  });
});

// Phase C Manage UI taxonomy: the editor payloads the tabs send must
// pass the one input schema, and Bloom stays framework-not-gate.
import { bloomBand, effectiveBloom, questInputSchema } from "../src/rules";

describe("taxonomy editor payloads (phase C)", () => {
  test("course update carries outcome/prerequisite/bloom/topics", () => {
    const parsed = classroomInputSchema.parse({
      action: "update-course", course_id: "c1", title: "Course",
      outcome: "Ship a system", prerequisite_course_id: null,
      bloom: "apply", category_ids: ["t1", "t2"],
    });
    expect(parsed.bloom).toBe("apply");
    expect(parsed.category_ids).toEqual(["t1", "t2"]);
    expect(classroomInputSchema.safeParse({
      action: "update-course", course_id: "c1", title: "Course", bloom: "genius",
    }).success).toBe(false);
  });
  test("quest update carries bloom/related/topics/sort_order", () => {
    const parsed = questInputSchema.parse({
      action: "update", id: "q1", title: "Quest", sort_order: 3,
      related_course_id: "c1", bloom: "create", category_ids: ["t9"],
    });
    expect(parsed.sort_order).toBe(3);
    expect(parsed.related_course_id).toBe("c1");
  });
  test("bloom bands collapse for display; lesson inherits course", () => {
    expect(bloomBand("remember")).toBe("Fondasi");
    expect(bloomBand("analyze")).toBe("Praktik");
    expect(bloomBand("create")).toBe("Mahir");
    expect(bloomBand(null)).toBeNull();
    expect(effectiveBloom(null, "apply")).toBe("apply");
    expect(effectiveBloom("create", "apply")).toBe("create");
  });
});
