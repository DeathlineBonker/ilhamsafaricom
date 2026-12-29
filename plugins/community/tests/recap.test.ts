// Tahap 1 recap: cadence per plan, gate, checklist, unsubscribe
// scopes, Medium-style section preview, sender/cap/dedupe locks.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  DEFAULT_RECAP_SCHEDULE, RECAP_POST_MAX_CHARS, RECAP_POSTS_PER_SECTION,
  RECAP_SWEEP_BATCH, RECAP_SWEEP_SCAN, recapDue, recapSections,
  renderRecapContent, type RecapPost,
} from "../src/recap";
import {
  DEFAULT_PREFS, emailPriority, nonMandatoryCapReached,
  parseExcludedCategoryIds, prefsAllow,
} from "../src/email";
import { senderForCategory } from "../../mailketing/src/door";

const src = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

// Monday 2026-12-28 07:00 Asia/Makassar = 2026-12-27T23:00Z.
const MON_0700 = new Date("2026-12-27T23:00:00Z");

describe("recap cadence due (Asia/Makassar)", () => {
  test("Standard/none never due; default schedule Mon 07:00", () => {
    expect(DEFAULT_RECAP_SCHEDULE).toEqual({ weeklyDay: 1, hour: 7 });
    expect(recapDue("none", DEFAULT_RECAP_SCHEDULE, MON_0700)).toBeNull();
  });

  test("Premium weekly: only Monday at/after 07:00, 7-day window", () => {
    expect(recapDue("weekly", DEFAULT_RECAP_SCHEDULE,
      new Date("2026-12-27T22:59:00Z"))).toBeNull(); // Mon 06:59
    const due = recapDue("weekly", DEFAULT_RECAP_SCHEDULE, MON_0700);
    expect(due).toEqual({
      cadence: "weekly", periodKey: "2026-12-28",
      since: "2026-12-20T23:00:00.000Z",
      until: "2026-12-27T23:00:00.000Z",
    });
    // Late cron catch-up same Monday keeps the anchored window.
    expect(recapDue("weekly", DEFAULT_RECAP_SCHEDULE,
      new Date("2026-12-28T10:00:00Z"))).toEqual(due); // Mon 18:00
    // Tuesday 07:00 Makassar: weekly not due again.
    expect(recapDue("weekly", DEFAULT_RECAP_SCHEDULE,
      new Date("2026-12-28T23:00:00Z"))).toBeNull();
  });

  test("VIP daily: every day, 24h window, no weekly double on Monday", () => {
    const monday = recapDue("daily", DEFAULT_RECAP_SCHEDULE, MON_0700);
    expect(monday).toEqual({
      cadence: "daily", periodKey: "2026-12-28",
      since: "2026-12-26T23:00:00.000Z",
      until: "2026-12-27T23:00:00.000Z",
    });
    expect(recapDue("daily", DEFAULT_RECAP_SCHEDULE,
      new Date("2026-12-27T22:59:00Z"))).toBeNull();
    expect(recapDue("daily", DEFAULT_RECAP_SCHEDULE,
      new Date("2026-12-28T23:00:00Z"))?.periodKey).toBe("2026-12-29");
    // The sweep keys members by their tier cadence only, so a
    // daily member is never also in the weekly bucket.
    const recap = src("plugins/community/src/recap.ts");
    expect(recap).toContain("filter(([, c]) => c === due.cadence)");
  });

  test("owner schedule day/hour is honoured", () => {
    const wed9 = { weeklyDay: 3, hour: 9 };
    // Wed 2026-12-30 09:00 Makassar = 01:00Z.
    expect(recapDue("weekly", wed9,
      new Date("2026-12-30T00:59:00Z"))).toBeNull();
    expect(recapDue("weekly", wed9,
      new Date("2026-12-30T01:00:00Z"))?.periodKey).toBe("2026-12-30");
    expect(recapDue("weekly", wed9, MON_0700)).toBeNull();
  });
});

const post = (over: Partial<RecapPost>): RecapPost => ({
  id: "p1", slug: "p1", title: "Post", body: "Writing", body_pt: null,
  image_url: "", author_id: "author", author_name: "Author",
  created_at: "2026-12-27T00:00:00.000Z",
  category_id: "cat-a", category_label: "Alpha", category_sort: 1,
  gate_tier: null, gate_level: 0,
  category_gate_tier: null, category_gate_level: 0,
  ...over,
});
const member = (tier: string, level = 9, userId = "member") =>
  ({ userId, tier, level });

describe("recap sections: checklist, gate, order, cap", () => {
  test("default subscribed to all; excluded category drops its section", () => {
    const posts = [
      post({ id: "b1", category_id: "cat-b", category_label: "Beta", category_sort: 2 }),
      post({ id: "a1" }),
    ];
    const all = recapSections(posts,
      { excludedCategoryIds: [], member: member("premium") });
    expect(all.map((s) => s.label)).toEqual(["Alpha", "Beta"]);
    const filtered = recapSections(posts,
      { excludedCategoryIds: ["cat-a"], member: member("premium") });
    expect(filtered.map((s) => s.label)).toEqual(["Beta"]);
    expect(recapSections(posts,
      { excludedCategoryIds: ["cat-a", "cat-b"], member: member("premium") }))
      .toEqual([]); // empty recap = no email
  });

  test("max 5 posts per section, input newest-first preserved", () => {
    const posts = Array.from({ length: 7 }, (_, i) =>
      post({ id: `p${i}`, title: `Post ${i}` }));
    const sections = recapSections(posts,
      { excludedCategoryIds: [], member: member("vip") });
    expect(RECAP_POSTS_PER_SECTION).toBe(5);
    expect(sections[0].posts.map((p) => p.id))
      .toEqual(["p0", "p1", "p2", "p3", "p4"]);
  });

  test("gate does not leak: category tier, post tier, level", () => {
    const posts = [
      post({ id: "open" }),
      post({ id: "cat-premium", category_id: "cat-p",
        category_label: "Premium room", category_sort: 2,
        category_gate_tier: "premium" }),
      post({ id: "post-vip", gate_tier: "vip" }),
      post({ id: "level3", category_id: "cat-l",
        category_label: "Level room", category_sort: 3,
        category_gate_tier: "member", category_gate_level: 3 }),
    ];
    const ids = (tier: string, level = 9) => recapSections(posts,
      { excludedCategoryIds: [], member: member(tier, level) })
      .flatMap((s) => s.posts.map((p) => p.id));
    expect(ids("standard")).toEqual(["open", "level3"]);
    expect(ids("premium")).toEqual(["open", "cat-premium", "level3"]);
    expect(ids("vip")).toContain("post-vip");
    expect(ids("premium", 2)).not.toContain("level3");
    expect(ids("premium", 3)).toContain("level3");
  });

  test("author sees own gated post; uncategorised post never sections", () => {
    const sections = recapSections([
      post({ id: "mine", gate_tier: "vip", author_id: "member" }),
      post({ id: "nocat", category_id: null }),
    ], { excludedCategoryIds: [], member: member("standard") });
    expect(sections.flatMap((s) => s.posts.map((p) => p.id)))
      .toEqual(["mine"]);
  });
});

describe("recap preview render (Medium sections)", () => {
  test("subject, hero, section, 1500-char writing, Read more, short link", () => {
    const long = "A".repeat(2000);
    const sections = recapSections([
      post({ id: "hero", slug: "hero-post", title: "<Hero> & title",
        author_name: "Ann <b>", body: long,
        image_url: "/api/community/media/hero.jpg" }),
      post({ id: "second", slug: "second-post", title: "Second",
        category_id: "cat-b", category_label: "Beta", category_sort: 2,
        body: "Short writing." }),
    ], { excludedCategoryIds: [], member: member("premium") });
    const out = renderRecapContent({
      brand: "Self Dev Quest", cadence: "weekly", sections,
      origin: "https://sdq-dev.nulis.in",
      dateLabel: "Monday, 28 December 2026",
    });
    expect(out.subject).toBe("Weekly recap: 2 new posts in Self Dev Quest");
    expect(out.heading).toBe("Weekly recap");
    expect(out.postCount).toBe(2);
    expect(out.bodyHtml).toContain(">Alpha</h2>");
    expect(out.bodyHtml).toContain(">Beta</h2>");
    expect(out.body).toContain("ALPHA");
    expect(out.body).toContain("BETA");
    // Hero image on the staging community hostname.
    expect(out.bodyHtml).toContain(
      "https://sdq-dev.nulis.in/api/community/media/hero.jpg");
    // Short post links, never the long community path.
    expect(out.bodyHtml).toContain("https://sdq-dev.nulis.in/feed/hero-post");
    expect(out.body).toContain("Read more: https://sdq-dev.nulis.in/feed/second-post");
    expect(out.bodyHtml).not.toContain("/community/sdq/feed/");
    // Title/author escaped in HTML.
    expect(out.bodyHtml).toContain("&lt;Hero&gt; &amp; title");
    expect(out.bodyHtml).not.toContain("<Hero>");
    expect(out.bodyHtml).toContain("Ann &lt;b&gt;");
    // Per-post writing budget: truncated, with Read more after it.
    expect(RECAP_POST_MAX_CHARS).toBe(1500);
    expect(out.body).not.toContain("A".repeat(1501));
    expect(out.body).toContain("A".repeat(1400));
    expect(out.bodyHtml).toContain("Read more");
  });

  test("daily wording", () => {
    const out = renderRecapContent({
      brand: "SDQ", cadence: "daily",
      sections: [{ categoryId: "cat-a", label: "Alpha",
        posts: [post({})] }],
      origin: "https://sdq.nulis.in", dateLabel: "Monday, 28 December 2026",
    });
    expect(out.subject).toBe("Daily recap: 1 new post in SDQ");
    expect(out.heading).toBe("Daily recap");
  });
});

describe("recap prefs, unsubscribe, sender, brakes", () => {
  test("defaults: recap on, announcements separate, all categories", () => {
    expect(DEFAULT_PREFS).toEqual({
      recap_enabled: true, announcements: true,
      recap_excluded_category_ids: [],
    });
    expect(prefsAllow(DEFAULT_PREFS, "recap")).toBe(true);
    expect(prefsAllow({ ...DEFAULT_PREFS, recap_enabled: false },
      "announcements")).toBe(true);
    expect(prefsAllow({ ...DEFAULT_PREFS, announcements: false },
      "recap")).toBe(true);
    expect(prefsAllow({ ...DEFAULT_PREFS, recap_enabled: false,
      announcements: false }, "transactional")).toBe(true);
  });

  test("excluded ids parse: dedupe, invalid dropped, capped", () => {
    expect(parseExcludedCategoryIds('["a","a","b",3,""]')).toEqual(["a", "b"]);
    expect(parseExcludedCategoryIds("not json")).toEqual([]);
    expect(parseExcludedCategoryIds(null)).toEqual([]);
    expect(parseExcludedCategoryIds(
      Array.from({ length: 150 }, (_, i) => `c${i}`))).toHaveLength(100);
  });

  test("sender + priority + cap stay on the one email door", () => {
    expect(senderForCategory("recap")).toBe("news@sdq.nulis.in");
    expect(senderForCategory("announcements")).toBe("news@sdq.nulis.in");
    expect(senderForCategory("transactional")).toBe("team@sdq.nulis.in");
    expect(emailPriority("transactional", "payment")).toBe(0);
    expect(emailPriority("recap", "recap")).toBe(2);
    expect(emailPriority("announcements", "announcement")).toBe(3);
    expect(nonMandatoryCapReached(1999)).toBe(false);
    expect(nonMandatoryCapReached(2000)).toBe(true);
  });

  test("unsubscribe scopes + checklist validation wiring", () => {
    const email = src("plugins/community/src/email.ts");
    expect(email).toContain(
      'category === "all" ? "recap_enabled = 0, announcements = 0"');
    expect(email).toContain('"announcements = 0"');
    expect(email).toContain('["recap", "daily_summary", "comments", "quests", "events",');
    expect(email).toContain("? \"recap_enabled = 0\"");
    // Forged checklist ids never persist: validated vs feed rows.
    expect(email).toContain("kind = 'feed'");
    expect(email).toContain(".filter((id) => valid.has(id))");
    // Footer unsubscribe is category-scoped by the email door.
    expect(email).toContain("category=${opts.category}");
    const page = src("src/pages/community/[slug]/unsubscribe.astro");
    expect(page).toContain('recap: "recap email"');
    expect(page.toLowerCase()).not.toContain("mandatory");
  });

  test("schema v54 seed/migration/schedule; sweep dedupe + batch", () => {
    const schema = src("plugins/community/src/schema.ts");
    expect(schema).toContain("WHEN 'premium' THEN 'weekly' WHEN 'vip' THEN 'daily'");
    expect(schema).toContain(
      "UPDATE community_notification_prefs SET recap_enabled = 0 WHERE daily_summary = 0");
    expect(schema).toContain(
      "ALTER TABLE community_notification_prefs DROP COLUMN daily_summary");
    expect(schema).toContain(
      "recap_weekly_day INTEGER NOT NULL DEFAULT 1");
    expect(schema).toContain(
      "recap_weekly_hour INTEGER NOT NULL DEFAULT 7");
    const recap = src("plugins/community/src/recap.ts");
    expect(recap).toContain("`recap:${due.cadence}:${due.periodKey}`");
    expect(recap).toContain("o.dedupe_key = ? || ':' || m.user_id");
    expect(recap).toContain("if (!sections.length) continue; // empty recap: no email");
    expect(RECAP_SWEEP_BATCH).toBe(50);
    expect(RECAP_SWEEP_SCAN).toBeGreaterThan(RECAP_SWEEP_BATCH);
    const plugin = src("plugins/community/src/plugin.ts");
    expect(plugin.indexOf("drainOutbox("))
      .toBeLessThan(plugin.indexOf("sweepRecap()"));
    expect(plugin).not.toContain("sweepDailySummary");
  });

  test("settings surfaces: checklist, teaser, status, MCP parity", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain("data-recap-categories");
    expect(layout).toContain("data-recap-teaser");
    expect(layout).toContain("data-recap-status");
    expect(layout).not.toContain("Daily summary");
    expect(layout).not.toContain("Always on:");
    const shell = src("src/pages/api/community/shell.ts");
    expect(shell).toContain("recapStatusForUser(user.id)");
    expect(shell).toContain('listCategories("feed")');
    const tools = src("plugins/community/src/mcp/tools.ts");
    expect(tools).toContain("recap_excluded_category_ids");
    expect(tools).toContain("recap_cadence");
  });
});
