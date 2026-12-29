// Audit-2 contract stages 1-3: P0 data-loss/layer/bell, draft
// privacy, authority truth, one gate answer.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { normalizeLessonBody } from "../src/classroom";
import {
  DRAFT_TTL_MS, draftKey, loadTextDraft, pruneDrafts, saveTextDraft,
  type DraftStorage,
} from "../src/editor-drafts";
import { businessSettingChanges, canModerateCategory, type ActorContext } from "../src/admin-team";
import { derivedBenefits, effectiveGateAllows, paidBypassesPostingLevelGate, resolveGate } from "../src/rules";
import { resourceGateRow } from "../src/resources";

const src = (p: string) => readFileSync(p, "utf8");
const pt = (text: string) => JSON.stringify([{
  _type: "block", _key: "a", style: "normal", markDefs: [],
  children: [{ _type: "span", _key: "b", text, marks: [] }],
}]);

describe("stage 1: lesson PT never silently empties", () => {
  test("invalid PT throws instead of storing empty", () => {
    expect(() => normalizeLessonBody("{not json")).toThrow();
    expect(() => normalizeLessonBody(JSON.stringify([{ _type: "html" }]))).toThrow();
  });
  test("oversized PT (>50k chars) throws", () => {
    expect(() => normalizeLessonBody(pt("x".repeat(50_001)))).toThrow();
  });
  test("valid PT and genuinely empty editor still work", () => {
    expect(normalizeLessonBody(pt("hello")).body).toContain("hello");
    expect(normalizeLessonBody("")).toEqual({ body_pt: "", body: "" });
    expect(normalizeLessonBody(undefined, "plain legacy").body).toContain("plain legacy");
  });
  test("client conversion failure aborts before send; editor hard-caps chars", () => {
    const tab = src("plugins/community/src/admin/ClassroomTab.tsx");
    expect(tab).not.toContain("catch { return \"\"; }");
    expect(tab).toContain("nothing was saved");
    // Kontrak G: the lesson hard cap lives in the one core.
    expect(src("plugins/community/src/wysiwyg.ts"))
      .toContain('CharacterCount.configure(profile.name === "lesson"');
  });
  test("slash menu mounts inside the dialog (top layer), not body", () => {
    // Kontrak G: core menus mount in the dialog container; the
    // LessonEditor skin has no menu DOM of its own.
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain('root.closest("dialog")');
    const editor = src("plugins/community/src/LessonEditor.tsx");
    expect(editor).not.toContain("document.body.appendChild");
    expect(editor).not.toContain("Suggestion");
  });
  test("bell is a declarative overlay popover (top layer, end-aligned)", () => {
    // Behaviour contract, not placement maths: the invoker points at
    // the popover, overlay.ts owns flip/shift clamping (proven in
    // menu-position.test.ts overlay behaviour at viewport edges).
    const layout = src("src/layouts/CommunityLayout.astro");
    // Exactly one invoker -> one end-aligned popover pair.
    expect(layout.match(/popovertarget="cm-bell-pop"/g)).toHaveLength(1);
    expect(layout.match(/id="cm-bell-pop" popover="auto" data-overlay="menu" data-overlay-align="end"/g)).toHaveLength(1);
    expect(layout).not.toContain("<details");
  });
});

function fakeStorage(seed: Record<string, string> = {}): DraftStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

describe("stage 1: draft privacy account-bound", () => {
  test("title draft is per-account and expires", () => {
    const s = fakeStorage();
    const owner = draftKey({ accountId: "o1", surface: "composer", contentId: "new", field: "title" });
    const member = draftKey({ accountId: "m1", surface: "composer", contentId: "new", field: "title" });
    saveTextDraft(s, owner, "Owner title", 1_000_000);
    expect(loadTextDraft(s, owner, 1_000_000)).toBe("Owner title");
    expect(loadTextDraft(s, member, 1_000_000)).toBeNull();
    expect(loadTextDraft(s, owner, 1_000_000 + DRAFT_TTL_MS + 1)).toBeNull();
  });
  test("legacy unbound title/lesson drafts are pruned, never restored", () => {
    const s = fakeStorage({
      "wys-draft-title:/community/sdq": "leaked title",
      "sdq-lesson-draft:l1": "{}",
      "wys-draft:/x:content:0": "{}",
    });
    expect(pruneDrafts(s, 1_000_000)).toBe(3);
    expect(s.map.size).toBe(0);
  });
  test("composer title uses the envelope; lesson save clears the real key", () => {
    const index = src("src/pages/community/[slug]/index.astro");
    expect(index).toContain("saveTextDraft(localStorage, titleDraftKey");
    expect(index).not.toContain("wys-draft-title:");
    const tab = src("plugins/community/src/admin/ClassroomTab.tsx");
    expect(tab).toContain("clearDraft(localStorage, draftKey({");
  });
});

describe("stage 2: authority truth", () => {
  const actor = (over: Partial<ActorContext>): ActorContext => ({
    userId: "u", role: 10, isOwner: false, moderatorCategories: [], ...over,
  });
  test("global moderator ('') can moderate any category", () => {
    expect(canModerateCategory(actor({ moderatorCategories: [""] }), "cat1")).toBe(true);
    expect(canModerateCategory(actor({ moderatorCategories: [""] }), null)).toBe(true);
    expect(canModerateCategory(actor({ moderatorCategories: ["cat1"] }), "cat2")).toBe(false);
  });
  test("actorContext keeps '' and never raises host role from staff_role mirror", () => {
    const team = src("plugins/community/src/admin-team.ts");
    expect(team).not.toContain("filter((r) => r.category_id)");
    expect(team).not.toContain("Math.max(role, membership?.staff_role");
    expect(team).toContain("role,");
    const guard = src("plugins/community/src/mcp/guard.ts");
    expect(guard).not.toContain("userStaffRole");
    expect(guard).not.toContain("Math.max(Number(user.role");
  });
  test("confirm-setting apply is bound to requester + current owner", () => {
    const store = src("plugins/community/src/store.ts");
    expect(store).toContain("pending.requested_by !== actor");
    expect(store).toContain("actor !== (await currentOwnerId())");
    const page = src("src/pages/community/[slug]/confirm-setting.astro");
    expect(page).toContain("isRequesterOwner");
  });
});

describe("stage 3: one gate answer", () => {
  test("matrix post row is stricter-of post/category", () => {
    const row = resourceGateRow("post", {
      id: "p1", title: "P", gate_tier: "free", gate_level: 0, status: "published",
      category_gate_tier: "premium", category_gate_level: 3,
    });
    expect(row.gate_tier).toBe("premium");
    expect(row.effective_gate_level).toBe(3);
    expect(row.stored_gate_tier).toBe("free");
    const b = derivedBenefits([row]);
    expect(b.standard.counts.post).toBe(0);
    expect(b.premium.counts.post).toBe(1);
  });
  test("lesson row inherits module gate, not just course", () => {
    const row = resourceGateRow("lesson", {
      id: "l1", title: "L", gate_tier: null, gate_level: 0, gate_mode: "inherit",
      status: "published", module_id: "m1",
      course_gate_tier: "member", course_gate_level: 0, course_gate_mode: "custom",
      module_gate_tier: "vip", module_gate_level: 2, module_gate_mode: "custom",
    });
    expect(row.gate_tier).toBe("vip");
    expect(row.effective_gate_level).toBe(2);
    expect(row.parent_gate_tier).toBe("vip");
  });
  test("null gate meaning per kind: category free, quest member", () => {
    expect(resourceGateRow("category", { id: "c", title: "C", gate_tier: null, gate_level: 0 }).gate_tier).toBe("free");
    expect(resourceGateRow("quest", { id: "q", title: "Q", gate_tier: null, gate_level: 0, status: "published" }).gate_tier).toBe("member");
  });
  test("effectiveGateAllows honours staff/override like the read gate", () => {
    const gate = { tier: "vip" as const, level: 5 };
    const standard = { tier: "standard", level: 1 };
    expect(effectiveGateAllows(gate, standard)).toBe(false);
    expect(effectiveGateAllows(gate, { ...standard, override: true })).toBe(true);
    expect(effectiveGateAllows(gate, { ...standard, staff: true })).toBe(true);
    expect(effectiveGateAllows(gate, { tier: "vip", level: 5 })).toBe(true);
  });
  test("mention recipients use override/staff/owner; locks use overrides", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed).toContain("ctx.overrides.has(`post:${postId}`)");
    expect(feed).toContain("id === ownerId || staffIds.has(id)");
    expect(feed).not.toContain("gateContext(id, { overrides: false })");
    const classroom = src("plugins/community/src/classroom.ts");
    expect(classroom).toContain("viewer.overrides?.has(key)");
  });
});

describe("Henry decisions", () => {
  test("paid bypass is posting level gate only, not resource/comment level gates", () => {
    expect(paidBypassesPostingLevelGate("premium")).toBe(true);
    expect(paidBypassesPostingLevelGate("standard")).toBe(false);
    // Resource level gate still applies to a paid member below level.
    const denied = resolveGate(
      [{ gate_tier: "premium", gate_level: 3, gate_mode: "custom" }],
      { loggedIn: true, activeMember: true, tier: "premium", level: 1 });
    expect(denied.allowed).toBe(false);
    expect(denied.denyReason).toBe("level:3");
    const feed = src("plugins/community/src/feed.ts");
    expect(feed).toContain('action === "post" && gateCtx && paidBypassesPostingLevelGate');
    expect(feed).not.toContain("paidBypassesLevelGate");
  });
  test("gated course catalog is searchable; lesson content stays gated", () => {
    const classroom = src("plugins/community/src/classroom.ts");
    expect(classroom).toContain("gated courses ARE catalog-searchable");
    const guard = src("plugins/community/src/mcp/guard.ts");
    // Catalog shape carries title/description/allowed, no lesson body.
    const catalog = guard.slice(guard.indexOf("export function publicCourse"),
      guard.indexOf("export function publicLesson"));
    expect(catalog).toContain("description: course.description");
    expect(catalog).toContain("allowed: gate.allowed");
    expect(catalog).not.toContain("body");
    expect(guard).toContain("video_url only when the lesson gate allows");
  });
  test("business settings owner-only, operational open to staff", () => {
    const current = {
      name: "SDQ", description: "d", description_pt: "", cover_url: "",
      visibility: "public", join_mode: "open", posting_gate: "first-post",
      comment_min_level: 0, leaderboard_min_level: 0,
      quota_standard: 0, quota_premium: 0, quota_vip: 0,
      referral_enabled: 1, referral_reward_days: 30,
      broadcast_min_interval_hours: 72,
    };
    // Staff resending saved business values + changing operational: ok.
    expect(businessSettingChanges(current, {
      ...current, referral_enabled: true,
      raid_mode: true, watched_words: "judi", automod_enabled: false,
    })).toEqual([]);
    // Any business change is named.
    expect(businessSettingChanges(current, { ...current, referral_enabled: true, name: "New" })).toEqual(["name"]);
    expect(businessSettingChanges(current, { posting_gate: "off" })).toEqual(["posting_gate"]);
    expect(businessSettingChanges(current, { quota_standard: 5 })).toEqual(["quota_standard"]);
    // Recap schedule (Tahap 1) is owner-only; the Mon 07:00
    // defaults the form resends are not a staff-blocking change.
    expect(businessSettingChanges(current, { recap_weekly_day: 1, recap_weekly_hour: 7 })).toEqual([]);
    expect(businessSettingChanges(current, { recap_weekly_day: 2 })).toEqual(["recap_weekly_day"]);
    expect(businessSettingChanges(current, { recap_weekly_hour: 9 })).toEqual(["recap_weekly_hour"]);
    // LT-14: trial is deleted, not a business field any more.
    expect(businessSettingChanges(current, { trial_days: 14 })).toEqual([]);
    // Handler logic: one dispatch (manage-routes.ts, Tahap 4 §3.1);
    // plugin.ts keeps only the host-door permission rationale.
    expect(src("plugins/community/src/manage-routes.ts")).toContain("businessSettingChanges(");
    expect(src("plugins/community/src/manage-routes.ts")).toContain("Operational settings are team work");
  });
});
