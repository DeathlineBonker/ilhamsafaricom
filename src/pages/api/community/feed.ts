// Member write door for the feed. Plugin routes are staff-RBAC, so members
// write through this site route: session + membership + the same CSRF header
// convention as EmDash API routes. No EmDash internals are touched.
import type { APIRoute } from "astro";
import { viewerUser } from "../../../lib/identity";
import { COMMUNITY_ID } from "../../../../plugins/community/src/constants";
import { canRoleNumber } from "../../../../plugins/community/src/capability";
import {
  createComment,
  createPost,
  toggleLike,
  deletePost,
  setPinned,
  setPinnedComment,
  editComment,
  deleteComment,
  editPost,
  moderate,
} from "../../../../plugins/community/src/feed";
import {
  safeErrorMessage,
  createCommentSchema,
  createPostSchema,
  editPostSchema,
  toggleLikeSchema,
} from "../../../../plugins/community/src/rules";
import { assertActiveMember, claimOwnerIfUnset, joinCommunity, membershipGate, syncMemberProfile, leaveCommunity, makeDefer } from "../../../../plugins/community/src/store";
import { logAdmin } from "../../../../plugins/community/src/members";
import { toggleProgress } from "../../../../plugins/community/src/classroom";
import { setRsvp } from "../../../../plugins/community/src/events";
import { reviewSubmission, submitQuest, withdrawQuest } from "../../../../plugins/community/src/gamification";
import { submitReview } from "../../../../plugins/community/src/reviews";
import { markAllRead, markOneRead } from "../../../../plugins/community/src/notifications";
import { reportContent } from "../../../../plugins/community/src/reports";
import { searchMembers } from "../../../../plugins/community/src/member-mentions";
import { updatePrefs } from "../../../../plugins/community/src/email";
import { ProfileInputError, updateOwnProfile } from "../../../../plugins/community/src/profile";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../../plugins/community/src/ratelimit";
import { actorContext, assertNotSanctioned, isModeratorActor } from "../../../../plugins/community/src/admin-team";
import { apiFail, apiResult, csrfGuard } from "../../../lib/api";

// Stage 5: this API auto-joins signed-in members, so it is also a
// referral-attribution door — a friend whose first signed-in action
// lands here (cached shell / deep link, intent long expired) is
// attributed from the 30-day cookie middleware put in locals, only
// when this request created the membership. Pending only; reward
// waits for their first paid order. Best-effort, never blocks.
async function attributeAutoJoin(
  locals: { referralCode?: string }, userId: string,
  preStatus: string | null, postStatus: string | null,
): Promise<void> {
  if (!locals.referralCode) return;
  const { recordReferralOnAutoJoin } = await import(
    "../../../../plugins/community/src/referral");
  await recordReferralOnAutoJoin({
    code: locals.referralCode, userId, preStatus, postStatus,
  }).catch(() => false);
}

export const prerender = false;

// Mutations are never shared-cached; tags name what a purge should
// drop (Cache-Tag on the public pages). No Cache API middleware.
const HEADERS = {
  "Cache-Control": "private, no-store",
  "Cache-Tag": "community,community-feed",
  "X-Cache-Invalidate": "community,community-feed",
};
const json = (data: unknown, status = 200) =>
  apiResult(data as { ok?: boolean; error?: string }, status, HEADERS);
const fail = (message: string, status: number) => apiFail(message, status, { headers: HEADERS });

// Mutations are POST-only: a GET here (e.g. a form that lost its
// intercept) is refused, never treated as a write, and comment
// bodies never travel in a URL query string.
export const GET: APIRoute = async () =>
  fail("Use POST for feed actions.", 405);

export const POST: APIRoute = async ({ locals, request }) => {
  const user = viewerUser(locals);
  if (!user) return fail("Sign in first", 401);
  const denied = csrfGuard(request, HEADERS);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as
    | { action?: string }
    | null;
  if (!body?.action) return fail("Missing action", 400);
  // P0 rate limits: likes and member search get their own buckets,
  // everything else is a write. Search must not starve (or be starved
  // by) posting: typing @name fires several debounced searches.
  const rlKind = body.action === "toggle-like" ? "like"
    : body.action === "member-search" ? "search" : "write";
  const rl = await checkRateLimits(await getEnv(), rlKind, { userId: user.id, ip: clientIp(request) });
  if (!rl.success) return tooManyRequests(rl.retryAfter);
  if (body.action === "leave-community") {
    const out = await leaveCommunity(user.id);
    return json(out, out.ok ? 200 : 403);
  }
  const author = { id: user.id, role: user.role ?? 10 };
  // Stage D: notifications/email/broadcast/mention side effects run
  // behind waitUntil (locals.cfContext) instead of blocking the
  // mutation response; falls back to fire-and-forget off-Workers.
  const defer = makeDefer(locals);
  try {
    // Moderation is staff work on existing members; the membership
    // doors are a write per request and not needed there.
    // Stage D: sign-in/surface arrival already auto-joined a public,
    // open community member before any composer action, so actions
    // whose handler
    // already assertActiveMember gain nothing from it but a serial
    // round-trip + profile sync (next page load re-syncs).
    // Staff keep it: it creates their membership/profile on first use.
    const assertCovered = !canRoleNumber(author.role, "gate.view") && [
      "create-post", "create-comment", "toggle-like", "edit-post",
      "edit-comment", "report-content", "member-search",
    ].includes(body.action);
    // Prefs / mark-read never auto-join: an existing active
    // membership is required, checked without creating a row.
    const noAutoJoin = ["update-email-prefs", "mark-notifications-read",
      "mark-notification-read", "update-my-profile"].includes(body.action);
    if (noAutoJoin) {
      await assertActiveMember({ id: user.id, role: user.role });
    } else if (body.action !== "moderate" && !assertCovered) {
      const gate = await membershipGate(COMMUNITY_ID, user.id);
      await Promise.all([syncMemberProfile(COMMUNITY_ID, user, gate), claimOwnerIfUnset(COMMUNITY_ID, user, gate)]);
      const postStatus = await joinCommunity(COMMUNITY_ID, user, {}, gate);
      await attributeAutoJoin(locals, user.id, gate.status, postStatus);
    } else if (assertCovered) {
      // Better Auth first-write: a member can reach the composer from
      // a cached shell / deep link before any surface load ran the
      // sign-in auto-join doors, so the membership row may not exist
      // yet and create-post died "membership not active". One gate
      // snapshot; join only when there is no row and no tombstone
      // (banned/left/private still fail in the handler, untouched).
      const gate = await membershipGate(COMMUNITY_ID, user.id);
      if (!gate.status && !gate.blocked) {
        const postStatus = await joinCommunity(COMMUNITY_ID, user, {}, gate);
        await attributeAutoJoin(locals, user.id, gate.status, postStatus);
      }
    }
    if (body.action === "member-search") {
      // @mention suggestion (ED-18): active members only, public fields
      // only, gated inside searchMembers. Query is capped server-side.
      const query = String((body as { query?: unknown }).query ?? "").slice(0, 50);
      return json({ members: await searchMembers(author, query) });
    }
    if (body.action === "create-post") {
      return json(await createPost(author,
        { ...createPostSchema.parse(body), origin: new URL(request.url).origin },
        { defer }));
    }
    if (body.action === "update-my-profile") {
      // Fase 3A: the human door to the same profile owner MCP
      // update_my_profile calls. Session user only — a user_id in
      // the body is ignored, never honoured.
      const b = body as { bio?: unknown; avatar_url?: unknown };
      if (b.bio === undefined && b.avatar_url === undefined)
        return fail("Nothing to update.", 400);
      if (b.bio !== undefined && b.bio !== null && typeof b.bio !== "string")
        return fail("Bio must be text.", 400);
      if (b.avatar_url !== undefined && b.avatar_url !== null
          && typeof b.avatar_url !== "string")
        return fail("Avatar must be an uploaded image or an https URL.", 400);
      try {
        return json(await updateOwnProfile(user.id, {
          bio: b.bio as string | null | undefined,
          avatar_url: b.avatar_url as string | null | undefined,
        }));
      } catch (e) {
        if (e instanceof ProfileInputError) return fail(e.message, 400);
        throw e;
      }
    }
    if (body.action === "update-email-prefs") {
      // Recap toggle + category checklist + announcements only.
      // Every other key is ignored here and in updatePrefs;
      // checklist ids are validated against feed categories there.
      const b = body as Record<string, unknown>;
      const patch: {
        recap_enabled?: boolean; announcements?: boolean;
        recap_excluded_category_ids?: string[];
      } = {};
      for (const k of ["recap_enabled", "announcements"] as const)
        if (typeof b[k] === "boolean") patch[k] = b[k] as boolean;
      if (Array.isArray(b.recap_excluded_category_ids)
          && b.recap_excluded_category_ids.every(
            (x) => typeof x === "string" && x.length <= 80)
          && b.recap_excluded_category_ids.length <= 100)
        patch.recap_excluded_category_ids =
          b.recap_excluded_category_ids as string[];
      return json({ prefs: await updatePrefs(user.id, patch) });
    }
    if (body.action === "edit-post") {
      const out = await editPost(user.id, editPostSchema.parse(body), user.role ?? 10, { defer });
      return json(out, out.ok ? 200 : 403);
    }
    if (body.action === "create-comment") {
      return json(await createComment(author, createCommentSchema.parse(body), { defer }));
    }
    if (body.action === "toggle-like") {
      const i = toggleLikeSchema.parse(body);
      return json(await toggleLike(author, i.target_type, i.target_id, { defer }));
    }
    if (body.action === "submit-review") {
      const b = body as { rating?: number; body?: string; body_pt?: string };
      return json(await submitReview(author, Number(b.rating), String(b.body ?? ""), b.body_pt));
    }
    if (body.action === "toggle-progress") {
      const lessonId = (body as { lesson_id?: string }).lesson_id;
      if (!lessonId) return fail("Missing lesson_id", 400);
      return json(await toggleProgress(author, lessonId));
    }
    if (body.action === "delete-post") {
      const postId = (body as { post_id?: string }).post_id;
      if (!postId) return fail("Missing post_id", 400);
      const ok = await deletePost(user.id, user.role ?? 10, postId);
      return json({ ok }, ok ? 200 : 403);
    }
    if (body.action === "pin-post") {
      const postId = (body as { post_id?: string }).post_id;
      if (!postId) return fail("Missing post_id", 400);
      const pinned = (body as { pinned?: boolean }).pinned === true;
      const ok = await setPinned(user.role ?? 10, postId, pinned, user.id, String((body as any).reason ?? ""));
      return json({ ok, pinned }, ok ? 200 : 403);
    }
    if (body.action === "pin-comment") {
      const b = body as { post_id?: string; comment_id?: string | null };
      if (!b.post_id) return fail("Missing post_id", 400);
      const ok = await setPinnedComment(author, b.post_id, b.comment_id ?? null);
      return json({ ok }, ok ? 200 : 403);
    }
    if (body.action === "edit-comment") {
      const b = body as { comment_id?: string; body?: string; body_pt?: string };
      if (!b.comment_id || !b.body) return fail("Missing comment", 400);
      const out = await editComment(user.id, b.comment_id, b.body, user.role ?? 10, b.body_pt, { defer });
      return json(out, out.ok ? 200 : 403);
    }
    if (body.action === "delete-comment") {
      const commentId = (body as { comment_id?: string }).comment_id;
      if (!commentId) return fail("Missing comment_id", 400);
      const ok = await deleteComment(user.id, user.role ?? 10, commentId);
      return json({ ok }, ok ? 200 : 403);
    }
    if (body.action === "rsvp-event") {
      const b = body as { event_id?: string; status?: string };
      if (!b.event_id || (b.status !== "going" && b.status !== "not_going"))
        return fail("Missing event or status", 400);
      return json(await setRsvp(user.id, user.role ?? 10, b.event_id, b.status));
    }
    if (body.action === "withdraw-quest") {
      const b = body as { submission_id?: string };
      if (!b.submission_id) return fail("Missing submission_id", 400);
      return json(await withdrawQuest(author, b.submission_id));
    }
    if (body.action === "submit-quest") {
      if (!canRoleNumber(user.role, "gate.view")) await assertNotSanctioned(user.id, "interact");
      const b = body as { quest_id?: string; body?: string; body_pt?: string; link_url?: string };
      if (!b.quest_id) return fail("Missing quest_id", 400);
      return json(await submitQuest(author, b.quest_id, b.body ?? "", b.link_url ?? "", b.body_pt));
    }
    if (body.action === "moderate") {
      // Slice 4: staff moderation in place (feed/post page), same backend
      // as the Manage queue. Server-side role check, never trust the UI.
      const actorCtx = await actorContext(user.id, user.role ?? 0);
      if (!isModeratorActor(actorCtx)) return fail("Moderators only", 403);
      const b = body as { mod_action?: string; target_type?: string; target_id?: string; reason?: string };
      if (!["approve", "hide", "trust", "restore", "dismiss"].includes(b.mod_action ?? "")
        || !["post", "comment", "member"].includes(b.target_type ?? "") || !b.target_id)
        return fail("Missing moderation target", 400);
      // skipQueue: the client updates optimistically and discards the
      // queue — recomputing it was most of the approve latency.
      await moderate(b.mod_action as never, b.target_type as never, b.target_id, user.id,
        { reason: b.reason ?? "", actorContext: actorCtx, skipQueue: true, defer });
      return json({ ok: true });
    }
    if (body.action === "review-quest") {
      if (!canRoleNumber(user.role, "moderation.queue")) return fail("Staff only", 403);
      const b = body as { submission_id?: string; decision?: string; note?: string };
      if (!b.submission_id || (b.decision !== "approved" && b.decision !== "rejected"))
        return fail("Missing submission or decision", 400);
      const out = await reviewSubmission(user.id, b.submission_id, b.decision, String(b.note ?? "").slice(0, 1000));
      // Audit log entry behind waitUntil: still written, no longer
      // serial after the review write (audit §6).
      defer(logAdmin(user.id, `quest.${b.decision}`, b.submission_id, String(b.note ?? ""), String(b.note ?? "")));
      return json(out);
    }
    if (body.action === "report-content") {
      const b = body as { target_type?: string; target_id?: string; reason?: string };
      if ((b.target_type !== "post" && b.target_type !== "comment") || !b.target_id)
        return fail("Missing report target", 400);
      return json(await reportContent(author, b.target_type, b.target_id, String(b.reason ?? ""), { defer }));
    }
    if (body.action === "mark-notification-read") {
      const id = (body as { id?: unknown }).id;
      if (typeof id !== "string" || !id) return fail("Missing notification id", 400);
      const out = await markOneRead(user.id, id);
      return json(out && typeof out === "object" ? out : { ok: true });
    }
    if (body.action === "mark-notifications-read") {
      return json(await markAllRead(user.id));
    }
    return fail("Unknown action", 400);
  } catch (e) {
    // P1-13: DB/driver/Zod internals never reach the client.
    const message = safeErrorMessage(e, "Request failed. Try again shortly.");
    return fail(message, message.startsWith("Request failed") ? 500 : 400);
  }
};
