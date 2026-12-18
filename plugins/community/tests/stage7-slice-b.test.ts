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
    expect(feed.match(/notifyCommentRecipients\(\{/g)?.length).toBe(3);
    expect(feed.match(/notifyPostCategoryRecipients\(\{/g)?.length).toBe(3);
    const approve = feed.slice(feed.indexOf('action === "approve" && row && row.status === "pending") {'));
    expect(approve).toContain("notifyCommentRecipients");
    expect(approve).toContain("notifyPostCategoryRecipients");
    // Pref-gated categories, deduped per comment/post.
    expect(feed).toContain('category: "comments"');
    expect(feed).toContain("dedupePrefix: `comment:${opts.commentId}`");
    expect(feed).toContain("comment-recipient:${opts.commentId}");
    // Trust also tells the author (was silent publish).
    expect(feed).toContain("trust-approve:");
  });
});

describe("bulk ban/remove email = single", () => {
  test("one copy: kind/subject/body for ban, remove, reinstate", () => {
    expect(memberStatusEmail("banned", { banDays: 7, reason: "spam" })).toEqual({
      kind: "member_banned",
      subject: "You were banned from the community",
      body: "Your account was banned for 7 day(s). Reason: spam You cannot post or use paid access while banned.",
    });
    expect(memberStatusEmail("banned", {}).body).not.toContain("day(s)");
    expect(memberStatusEmail("removed", { reason: "raid" })).toEqual({
      kind: "member_removed",
      subject: "You were removed from the community",
      body: "Your membership was removed. Reason: raid",
    });
    expect(memberStatusEmail("active").kind).toBe("member_reinstated");
  });

  test("bulk reads emails before delete and sends mandatory mail", () => {
    const bulk = members.slice(members.indexOf("export async function bulkMembers"));
    expect(bulk).toContain("bulkEmails");
    expect(bulk.indexOf("bulkEmails.set")).toBeLessThan(bulk.indexOf("DELETE FROM community_memberships"));
    expect(bulk).toContain("notifyMemberMandatory({ userId: id, email, ...mail })");
    // Effective days (moderator default) drive tombstone + email alike.
    expect(bulk).toContain("banLimitDays(opts.actorContext, opts.banDays)");
    expect(bulk).toContain("bulkBanDays ? new Date");
    // Single path uses the same copy helper (no parallel wording).
    expect(members.match(/memberStatusEmail\(/g)?.length).toBeGreaterThanOrEqual(3);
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
