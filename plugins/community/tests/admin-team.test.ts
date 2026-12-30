// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  banLimitDays, BUSINESS_SETTING_FIELDS, businessSettingChanges,
  canExportPii, canModerateCategory,
  isAdminActor, isModeratorActor, isStaffActor, SANCTION_DURATIONS,
  MODERATOR_BAN_MAX_DAYS, type ActorContext,
} from "../src/admin-team";
import { SCHEMA_VERSION } from "../src/schema";
import { membersInputSchema, moderationInputSchema } from "../src/rules";

const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
  userId: "u1", role: 10, isOwner: false, moderatorCategories: [], ...over,
});

describe("Contract 3 admin team & audit", () => {
  test("schema v22 for moderators, sanctions, audit reason", () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(22);
  });

  test("role ladder: owner > admin(50) > staff(20) > assigned moderator > member", () => {
    expect(isAdminActor(actor({ isOwner: true }))).toBe(true);
    expect(isAdminActor(actor({ role: 50 }))).toBe(false); // editor, not owner
    expect(isAdminActor(actor({ role: 20 }))).toBe(false);
    expect(isStaffActor(actor({ role: 20 }))).toBe(true);
    expect(isModeratorActor(actor({ moderatorCategories: ["cat1"] }))).toBe(true);
    expect(isModeratorActor(actor())).toBe(false);
  });

  test("export PII is owner/admin only, never staff or moderator", () => {
    expect(canExportPii(actor({ isOwner: true }))).toBe(true);
    expect(canExportPii(actor({ role: 50 }))).toBe(false); // editor cannot export PII
    expect(canExportPii(actor({ role: 20 }))).toBe(false);
    expect(canExportPii(actor({ moderatorCategories: [""] }))).toBe(false);
  });

  test("category moderator scope: own category only, uncategorized staff/global", () => {
    const cat = actor({ moderatorCategories: ["cat1"] });
    expect(canModerateCategory(cat, "cat1")).toBe(true);
    expect(canModerateCategory(cat, "cat2")).toBe(false);
    expect(canModerateCategory(cat, null)).toBe(false);
    expect(canModerateCategory(actor({ moderatorCategories: [""] }), null)).toBe(true);
    expect(canModerateCategory(actor({ role: 20 }), "anything")).toBe(true);
    expect(canModerateCategory(actor(), "cat1")).toBe(false);
  });

  test("moderator ban is limited to 7 days; staff+ ban may be permanent (§9.3)", () => {
    const mod = actor({ moderatorCategories: ["cat1"] });
    expect(banLimitDays(mod)).toBe(MODERATOR_BAN_MAX_DAYS);
    expect(banLimitDays(mod, 1)).toBe(1);
    expect(() => banLimitDays(mod, 8)).toThrow(/at most 7 days/);
    expect(() => banLimitDays(mod, 0)).toThrow();
    expect(banLimitDays(actor({ role: 20 }))).toBeNull();
    expect(banLimitDays(actor({ role: 40 }))).toBeNull();
    expect(banLimitDays(actor({ role: 50 }))).toBeNull();
    expect(banLimitDays(actor({ isOwner: true }), 30)).toBe(30);
    expect(() => banLimitDays(actor())).toThrow(/Only moderators/);
  });

  test("sanction durations are presets; warn is record-only", () => {
    expect(SANCTION_DURATIONS.warn).toEqual([null]);
    expect(SANCTION_DURATIONS.mute).toEqual([1, 24, 168]);
    expect(SANCTION_DURATIONS.timeout).toEqual([1, 24, 168]);
  });


  test("about gallery is owner-only business: change flagged, resend is not", () => {
    const gallery = [
      { kind: "embed", provider: "youtube", providerId: "dQw4w9WgXcQ" },
      { kind: "image", src: "/api/community/media/community/abc-123.jpg" },
    ];
    const current = { about_media_json: JSON.stringify(gallery) };
    // Resending the saved gallery (settings form / MCP merge) is
    // not a change staff get blocked for.
    expect(businessSettingChanges(current, { about_media: gallery }))
      .toEqual([]);
    // Reorder, replace, or clear = a business change (owner-only).
    expect(businessSettingChanges(current,
      { about_media: [...gallery].reverse() })).toEqual(["about_media"]);
    expect(businessSettingChanges(current, { about_media: [] }))
      .toEqual(["about_media"]);
    // No gallery saved yet: empty resend is not a change, adding
    // the first slide is.
    expect(businessSettingChanges({ about_media_json: "" },
      { about_media: [] })).toEqual([]);
    expect(businessSettingChanges({ about_media_json: "" },
      { about_media: gallery })).toEqual(["about_media"]);
    // Omitting the field never counts.
    expect(businessSettingChanges(current, {})).toEqual([]);
  });

  test("input schemas carry reason + sanction/moderator/restore actions", () => {
    const m = membersInputSchema.parse({
      action: "sanction", user_id: "u2", sanction_kind: "mute",
      duration_hours: 24, reason: "spam links",
    });
    expect(m.reason).toBe("spam links");
    expect(membersInputSchema.parse({ action: "moderator", user_id: "u2", category_id: "c1", assign: true }).assign).toBe(true);
    expect(membersInputSchema.parse({ action: "export", reason: "monthly report" }).reason).toBe("monthly report");
    const q = moderationInputSchema.parse({ action: "restore", target_type: "post", target_id: "p1", reason: "false positive" });
    expect(q.action).toBe("restore");
    expect(moderationInputSchema.parse({ action: "hidden", page: 2 }).page).toBe(2);
  });
});

describe("community links stay owner-only business settings", () => {
  test("links in BUSINESS_SETTING_FIELDS; platform/icon edits count as changes", () => {
    expect(BUSINESS_SETTING_FIELDS).toContain("links" as never);
    const current = {
      links_json: JSON.stringify([
        { label: "Facebook", url: "https://www.facebook.com/x" },
      ]),
    };
    // Same link, canonical platform spelled out: not a change, so a
    // staff operational save never trips the owner-only gate.
    expect(businessSettingChanges(current, { links: [
      { platform: "facebook", label: "Facebook", url: "https://www.facebook.com/x" },
    ] })).toEqual([]);
    expect(businessSettingChanges(current, { links: [
      { platform: "website", label: "Site", url: "https://x.example",
        icon_url: "/api/community/media/community/is-1.png" },
    ] })).toEqual(["links"]);
    expect(businessSettingChanges(current, { links: [] }))
      .toEqual(["links"]);
  });
});
