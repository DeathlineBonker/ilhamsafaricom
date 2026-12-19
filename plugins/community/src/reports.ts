// Member reports + moderation queue (moved out of notifications.ts,
// Batch 2). Report alert = team bell + summary lane via the registry.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { canRoleNumber } from "./capability";
import { getDb, assertActiveMember, logAdmin, type DeferFn } from "./store";
import { notify } from "./notifications";
import { notifyEvent } from "./email";

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

export const REPORT_REASONS = [
  "spam", "harassment", "hate", "sexual", "violence", "misinformation", "other",
] as const;
export const AUTO_HIDE_WEIGHT = 5;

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
    ? db.prepare("SELECT author_id, status, slug, category_id FROM community_posts WHERE id = ? AND community_id = ? AND deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; status: string; slug: string | null; category_id: string | null }>()
    : db.prepare("SELECT c.author_id, c.post_id, c.status, p.category_id FROM community_comments c LEFT JOIN community_posts p ON p.id = c.post_id WHERE c.id = ? AND c.community_id = ? AND c.deleted_at IS NULL")
        .bind(targetId, COMMUNITY_ID).first<{ author_id: string; post_id: string; status: string; category_id: string | null }>();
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
      : `${COMMUNITY_PATH}/feed/${(target as { post_id?: string }).post_id ?? ""}?comment=${targetId}`;
    const note = notify(target.author_id, reporter.id, "moderation",
      `Your ${targetType} was hidden after member reports and is waiting for moderator review.`, href);
    if (opts.defer) opts.defer(note); else await note;
  }
  // Alert the team on the first open report and again if it auto-hides;
  // intermediate reports just join the queue (no flood).
  if ((total?.w ?? 0) === weight || autoHidden) {
    const alert = notifyEvent({
      kind: "team", actorId: reporter.id, audience: "moderators",
      categoryId: target.category_id ?? null, excludeUserId: reporter.id,
      text: `A member reported a ${targetType}. Open the moderation queue to review it.`,
      href: `${COMMUNITY_PATH}/manage#overview`,
      email: {
        subject: "Content reported",
        body: `A member reported a ${targetType}. Open the moderation queue to review it.`,
        ctaLabel: "Open moderation", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
      },
      dedupeKey: `report:${targetType}:${targetId}:${autoHidden ? "hidden" : "open"}:${now().slice(0, 10)}`,
    });
    if (opts.defer) opts.defer(alert);
    else void alert.catch(() => {});
  }
  return { ok: true, auto_hidden: autoHidden };
}
