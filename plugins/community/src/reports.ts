// Member reports + moderation queue (moved out of notifications.ts,
// Batch 2). Report alert = team bell + summary lane via the registry.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { getDb, assertActiveMember, logAdmin, type DeferFn } from "./store";
import { emailForUser, notifyEvent } from "./email";
import { bodyExcerpt } from "./portable";

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export const REPORT_REASONS = [
  "spam", "harassment", "hate", "sexual", "violence", "misinformation", "other",
] as const;
export const AUTO_HIDE_WEIGHT = 5;

/** Human label for a report reason key; never show the raw key. */
export const REPORT_REASON_LABELS: Record<string, string> = {
  spam: "Spam", harassment: "Harassment", hate: "Hateful content",
  sexual: "Sexual content", violence: "Violence",
  misinformation: "Misinformation", other: "Other",
};

/** Pure: reporter weight. Staff report alone can auto-hide; trusted and
 *  established members count more; a fresh account counts least. */
export function reportWeight(input: { role?: number; trusted?: boolean; points?: number }): number {
  if (canRoleNumber(input.role, "gate.view")) return AUTO_HIDE_WEIGHT;
  if (input.trusted) return 3;
  if ((input.points ?? 0) >= 100) return 2;
  return 1;
}
export function shouldAutoHide(totalWeight: number): boolean {
  return totalWeight >= AUTO_HIDE_WEIGHT;
}

/** Member report -> moderation queue. Deduped per reporter+target while
 *  open. Weighted: crossing AUTO_HIDE_WEIGHT hides the content pending
 *  review (hold_reason='reported') and notifies the author. */
export async function reportContent(
  reporter: { id: string; role?: number },
  targetType: "post" | "comment", targetId: string, reason: string,
  opts: { defer?: DeferFn } = {},
): Promise<{ ok: true; already?: boolean; auto_hidden?: boolean }> {
  const db = await getDb();
  const cleanReason = (REPORT_REASONS as readonly string[]).includes(reason) ? reason : "other";
  const activeP = assertActiveMember(reporter);
  const targetP = targetType === "post"
    ? db.prepare(`SELECT p.author_id, p.status, p.slug, p.category_id, p.title, p.body,
                    c.label AS category_label
                  FROM community_posts p
                  LEFT JOIN community_categories c ON c.id = p.category_id
                  WHERE p.id = ? AND p.community_id = ? AND p.deleted_at IS NULL`)
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; status: string; slug: string | null; category_id: string | null; title: string; body: string; category_label: string | null }>()
    : db.prepare(`SELECT c.author_id, c.post_id, c.status, c.body, p.category_id,
                    p.title AS post_title, p.slug, cat.label AS category_label
                  FROM community_comments c
                  LEFT JOIN community_posts p ON p.id = c.post_id
                  LEFT JOIN community_categories cat ON cat.id = p.category_id
                  WHERE c.id = ? AND c.community_id = ? AND c.deleted_at IS NULL`)
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; post_id: string; status: string; body: string; category_id: string | null; post_title: string | null; slug: string | null; category_label: string | null }>();
  const existingP = db.prepare(
    `SELECT id FROM community_reports WHERE community_id = ? AND reporter_id = ?
       AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, reporter.id, targetType, targetId).first<{ id: string }>();
  const meP = db.prepare(
    "SELECT trusted, points_total FROM community_memberships WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, reporter.id).first<{ trusted: number; points_total: number }>();
  for (const p of [targetP, existingP, meP]) p.catch(() => {});
  await activeP;
  const target = await targetP;
  if (!target) throw new Error("Content not found");
  if (target.author_id === reporter.id) throw new Error("You cannot report your own content");
  const [existing, me] = await Promise.all([existingP, meP]);
  if (existing) return { ok: true, already: true };
  const weight = reportWeight({
    role: reporter.role ?? 0,
    trusted: me?.trusted === 1, points: me?.points_total ?? 0,
  });
  await db.prepare(
    `INSERT INTO community_reports
       (id, community_id, reporter_id, target_type, target_id, reason, status, weight, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).bind(uid(), COMMUNITY_ID, reporter.id, targetType, targetId, cleanReason, weight, now()).run();
  const total = await db.prepare(
    `SELECT COALESCE(SUM(weight), 0) AS w FROM community_reports
     WHERE community_id = ? AND target_type = ? AND target_id = ? AND status = 'open'`,
  ).bind(COMMUNITY_ID, targetType, targetId).first<{ w: number }>();
  // Accurate copy data: what was reported, by whom, for what.
  const reasonLabel = REPORT_REASON_LABELS[cleanReason] ?? "Other";
  const postTitle = ((target as { title?: string; post_title?: string | null }).title
    ?? (target as { post_title?: string | null }).post_title ?? "")
    .replace(/https?:\/\/\S+/g, "").trim();
  const excerpt = bodyExcerpt(target.body ?? "", null, 180)
    .replace(/https?:\/\/\S+/g, "[link]");
  const what = targetType === "post"
    ? `post "${postTitle || "Untitled post"}"`
    : `comment on "${postTitle || "a post"}"`;
  const reporterRow = await db.prepare(
    "SELECT display_name FROM community_profiles WHERE user_id = ?",
  ).bind(reporter.id).first<{ display_name: string }>().catch(() => null);
  const reporterName = reporterRow?.display_name?.trim() || "A member";
  const category = target.category_label ? ` in ${target.category_label}` : "";
  let autoHidden = false;
  if (shouldAutoHide(total?.w ?? 0) && target.status === "published") {
    const table = targetType === "post" ? "community_posts" : "community_comments";
    await db.prepare(`UPDATE ${table} SET status = 'hidden', hold_reason = 'reported' WHERE id = ?`)
      .bind(targetId).run();
    autoHidden = true;
    await logAdmin("system", "moderation.auto-hide", `${targetType}:${targetId}`,
      `weight ${total?.w ?? 0}`, cleanReason);
    const href = targetType === "post"
      ? `${COMMUNITY_PATH}/feed/${(target as { slug?: string | null }).slug ?? targetId}`
      : `${COMMUNITY_PATH}/feed/${(target as { slug?: string | null }).slug ?? (target as { post_id?: string }).post_id ?? ""}?comment=${targetId}`;
    // Author hears it realtime (mandatory moderation lane), not bell
    // only: their content just disappeared. Dedupe carries the
    // transition moment — a later restore + second auto-hide is a
    // new event, while this transition itself can only fire once
    // (the content is no longer published afterwards).
    const note = (async () => notifyEvent({
      kind: "moderation", actorId: "system",
      recipients: [{ user_id: target.author_id,
        email: await emailForUser(target.author_id).catch(() => "") }],
      text: `Your ${what} was hidden after member reports and is waiting for moderator review.`,
      href,
      email: {
        subject: `Your ${targetType} was hidden pending review: "${postTitle || "Untitled"}"`,
        body: `Your ${what}${category} was hidden after member reports and is waiting for moderator review. This is not a final decision — a moderator will review it and it can be restored.${excerpt ? `\n\n"${excerpt}"` : ""}`,
        ctaLabel: targetType === "post" ? "View your post" : "View your comment",
        ctaPath: href,
      },
      emailKind: "moderation_auto_hidden",
      dedupeKey: `report-auto-hidden:${targetType}:${targetId}:${now()}`,
    }))();
    if (opts.defer) opts.defer(note); else await note.catch(() => {});
  }
  // Alert the team on the first open report and again if it auto-hides;
  // intermediate reports just join the queue (no flood). The auto-hide
  // alert is an escalation with different copy, not a repeat.
  if ((total?.w ?? 0) === weight || autoHidden) {
    const subject = autoHidden
      ? `Auto-hidden after reports: ${what}`
      : `Reported ${targetType}: "${postTitle || "Untitled"}"`;
    const body = autoHidden
      ? `${reporterName} reported the ${what}${category} (${reasonLabel}). Member reports have now hidden it automatically, so it is no longer visible and needs moderator review.${excerpt ? `\n\n"${excerpt}"` : ""}`
      : `${reporterName} reported the ${what}${category} (${reasonLabel}). It is still visible; review it in the moderation queue.${excerpt ? `\n\n"${excerpt}"` : ""}`;
    const alert = notifyEvent({
      kind: "team", actorId: reporter.id, audience: "moderators",
      categoryId: target.category_id ?? null, excludeUserId: reporter.id,
      // Fragment: bell UI/summary prefixes the reporter's name.
      text: autoHidden
        ? `reported the ${what}${category} (${reasonLabel}) — auto-hidden after reports, needs moderator review`
        : `reported the ${what}${category} (${reasonLabel}) — needs moderator review`,
      href: `${COMMUNITY_PATH}/manage#overview`,
      email: {
        subject, body,
        ctaLabel: "Open moderation", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
      },
      dedupeKey: `report:${targetType}:${targetId}:${autoHidden ? "hidden" : "open"}:${now().slice(0, 10)}`,
    });
    if (opts.defer) opts.defer(alert);
    else void alert.catch(() => {});
  }
  return { ok: true, auto_hidden: autoHidden };
}
