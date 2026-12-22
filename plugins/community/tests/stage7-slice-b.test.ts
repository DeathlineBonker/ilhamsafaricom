// Stage 7 slice B: approve-pending recipients, bulk ban/remove email,
// quest self-review. Pure helpers + wiring (DB doors need the EmDash
// env binding, so route-level behaviour is pinned by source order,
// same style as notifications-complete.test.ts).
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { commentRecipientBells } from "../src/feed";
import { memberStatusEmail } from "../src/members";

const src = (p: string) => readFileSync(p, "utf8");
const feed = src("plugins/community/src/feed.ts");
const members = src("plugins/community/src/members.ts");
const gamification = src("plugins/community/src/gamification.ts");

describe("approve pending: comment recipients", () => {
  test("post author + answered author, never self, never double", () => {
    expect(commentRecipientBells({ authorId: "a", postAuthorId: "p" }))
      .toEqual([{ userId: "p", text: "commented on your post" }]);
    expect(commentRecipientBells({
      authorId: "a", postAuthorId: "p", parentAuthorId: "r", hasParent: true,
    })).toEqual([
      { userId: "p", text: "replied in your post" },
      { userId: "r", text: "replied to your comment" },
    ]);
    // Replying in own post / to own comment: nobody to tell.
    expect(commentRecipientBells({ authorId: "a", postAuthorId: "a" })).toEqual([]);
    expect(commentRecipientBells({
      authorId: "a", postAuthorId: "p", parentAuthorId: "p", hasParent: true,
    })).toEqual([{ userId: "p", text: "replied in your post" }]);
    expect(commentRecipientBells({
      authorId: "a", postAuthorId: "a", parentAuthorId: "r", hasParent: true,
    })).toEqual([{ userId: "r", text: "replied to your comment" }]);
  });

  test("approve + trust notify recipients; create reuses the same door", () => {
    // One helper, three call sites: create-published, approve, trust.
    // Batch2: comment/category activity is bell + daily summary,
    // never a per-event pref-gated email category.
    expect(feed.match(/notifyCommentRecipients\(\{/g)?.length).toBe(3);
    const approve = feed.slice(feed.indexOf('action === "approve" && row && row.status === "pending") {'));
    expect(approve).toContain("notifyCommentRecipients");
    expect(feed).not.toContain('category: "comments"');
    expect(feed).not.toContain("category_subs");
    // Trust also tells the author (was silent publish).
    expect(feed).toContain("trust-approve:");
  });
});

describe("bulk ban/remove email = single", () => {
  test("one copy: kind/subject/body for ban, remove, reinstate", () => {
    const banned = memberStatusEmail("banned", { banDays: 7, reason: "spam" });
    expect(banned.kind).toBe("member_banned");
    expect(banned.body).toContain("7 days");
    expect(banned.body).toContain("spam");
    expect(banned.body).not.toContain("day(s)");
    expect(memberStatusEmail("banned", { banDays: 1 }).body).toContain("1 day.");
    expect(memberStatusEmail("banned", {}).body).toContain("no end date");
    const removed = memberStatusEmail("removed", { reason: "raid" });
    expect(removed.kind).toBe("member_removed");
    expect(removed.body).toContain("raid");
    expect(removed.body).toContain("join again");
    expect(memberStatusEmail("active").kind).toBe("member_reinstated");
  });

  test("bulk reads emails before delete and sends mandatory mail", () => {
    const bulk = members.slice(members.indexOf("export async function bulkMembers"));
    expect(bulk).toContain("bulkEmails");
    expect(bulk.indexOf("bulkEmails.set")).toBeLessThan(bulk.indexOf("DELETE FROM community_memberships"));
    // Ban/remove mail is mandatory: never gated by email prefs.
    expect(bulk).not.toContain("getPrefs");
    expect(bulk).not.toContain("daily_summary");
    // Effective days (moderator default) drive tombstone + email alike.
    expect(bulk).toContain("banLimitDays(opts.actorContext, opts.banDays)");
    expect(bulk).toMatch(/bulkExpiresAt = bulkBanDays\s*\? new Date/);
    // Single path uses the same copy helper (no parallel wording).
    expect(members.match(/memberStatusEmail\(/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("quest self-review prevented", () => {
  test("guard sits in reviewSubmission before the atomic claim", () => {
    const review = gamification.slice(gamification.indexOf("export async function reviewSubmission"));
    const guard = review.indexOf("reviewerId === sub.user_id");
    const claim = review.indexOf("UPDATE community_quest_submissions");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(claim);
    expect(review).toContain("You cannot review your own quest submission");
  });
});

describe("batch2 prefs + mark-read guards", () => {
  const feedApi = src("src/pages/api/community/feed.ts");
  const notifPage = src("src/pages/community/[slug]/notifications.astro");
  const layout = src("src/layouts/CommunityLayout.astro");
  const shellApi = src("src/pages/api/community/shell.ts");
  const ADMIN_PREFS = ["admin_alerts", "admin_reports", "admin_queue",
    "admin_payments", "admin_quests", "admin_system"];

  test("no admin_* prefs or category_subs on any member surface", () => {
    for (const [name, text] of [["feedApi", feedApi], ["notifPage", notifPage],
      ["layout", layout], ["shellApi", shellApi]] as const)
      for (const k of [...ADMIN_PREFS, "category_subs"])
        expect(text, `${name}:${k}`).not.toContain(k);
  });

  test("mandatory email cannot be turned off from the feed api", () => {
    // Only the two optional toggles are read from the body; every
    // other key is ignored, and the dead get-email-prefs is gone.
    expect(feedApi).toContain('["daily_summary", "announcements"]');
    expect(feedApi).not.toContain("get-email-prefs");
    // One prefs surface: Settings panel holds exactly the two optional
    // toggles; the notifications page is the list only (no prefs door).
    const toggles = [...layout.matchAll(/data-cm-pref="([^"]+)"/g)].map((m) => m[1]);
    expect(toggles.sort()).toEqual(["announcements", "daily_summary"]);
    expect(notifPage).not.toContain("data-pref");
    expect(notifPage).not.toContain("getPrefs");
    // Always-on line stays exact: member promise that payment/security
    // email cannot be switched off (business contract, not copy pin).
    expect(layout).toContain("Always on: payments, security, invites, bans, plan changes.");
    expect(layout).not.toContain("cannot be turned off");
  });

  test("prefs/mark-read require membership, never auto-join", () => {
    expect(feedApi).toContain('"mark-notification-read"');
    expect(feedApi).toContain("markOneRead(user.id, id)");
    expect(feedApi.indexOf("assertActiveMember"))
      .toBeLessThan(feedApi.indexOf("joinCommunity(COMMUNITY_ID"));
    // reportContent lives in reports.ts now, not notifications.ts
    expect(feedApi).toContain('from "../../../../plugins/community/src/reports"');
    expect(feedApi).not.toContain("reportContent } from \"../../../../plugins/community/src/notifications\"");
  });
});
