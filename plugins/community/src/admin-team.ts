// Four community roles (Henry 2026-12-20): Owner > Editor >
// Moderator (global membership role) > Member, plus category-scoped
// moderator assignments. PII export is Owner-only; Moderator may
// mark paid; broadcast is Editor+Owner. A category moderator can
// only act inside their category with a short, reasoned ban.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import { can, canRoleNumber, capabilityActorFromLegacy, isOwnerPerson } from "./capability";
import { membershipRoleNumber, membershipStaffPersonIds } from "./identity";
import { currentOwnerId, getDb, logAdmin } from "./store";
import { communityLinksJson, levelConfigJson, parseAboutMedia, serializeAboutMedia } from "./rules";
import { emailForUser, notifyEvent } from "./email";
import { fullDateTime } from "../../../src/lib/format";

export interface ActorContext {
  userId: string;
  role: number;
  isOwner: boolean;
  /** '' = global moderator; otherwise category ids. */
  moderatorCategories: string[];
}

/** All predicates below delegate to the ONE capability table
 *  (capability.ts); exported names/signatures stay for callers. */
const capActor = (a: ActorContext) => capabilityActorFromLegacy(a);

/** Owner only — the member.exportPii row. Name kept for callers;
 *  there is no community Admin role anymore. */
export const isAdminActor = (a: ActorContext) => can(capActor(a), "member.exportPii");
/** Global team floor: Owner/Editor/global Moderator. A category-
 *  scoped moderator is NOT global team (no gate view, no payment
 *  desk, no permanent ban). */
export const isStaffActor = (a: ActorContext) => {
  const actor = capActor(a);
  if (actor.role === "owner" || actor.role === "editor") return true;
  return actor.role === "moderator" && actor.globalTeam === true;
};

/** Capability truth (C2): ONE table read by server handlers and sent
 *  to Manage UI via summary.capabilities, so a button can never promise
 *  what the server refuses. Setting an access gate is OWNER-only
 *  (gate = paid-value authority; gate.free is owner-only too, parity
 *  with the explicit gate.set routes); staff may only view/search. */
export const canSetGate = (a: ActorContext) =>
  can(capActor(a), "business.decide") && can(capActor(a), "gate.free");
export const canViewGates = (a: ActorContext) => isStaffActor(a);
/** Classroom manager: Owner/Editor (capability table). */
export const canManageClassroom = (a: ActorContext) =>
  can(capActor(a), "classroom.manage");
/** Export contains member emails (PII): Owner only. */
export const canExportPii = (a: ActorContext) => can(capActor(a), "member.exportPii");
/** Payment desk: Moderator may mark paid (Henry 2026-12-20);
 *  scoped category moderators excluded via global-team floor.
 *  Refund + cashier settings stay Owner-only. */
export const canPaymentDesk = (a: ActorContext) =>
  isStaffActor(a) && can(capActor(a), "payment.markPaid");
export const canManageQuests = (a: ActorContext) =>
  can(capActor(a), "quest.manage");
export const canReviewQuests = (a: ActorContext) =>
  can(capActor(a), "quest.review");
export const canPaymentRefund = (a: ActorContext) =>
  can(capActor(a), "payment.refund");
export const canCashierSettings = (a: ActorContext) =>
  can(capActor(a), "business.decide");
export function capabilitiesFor(a: ActorContext) {
  return {
    canSetGate: canSetGate(a),
    canViewGates: canViewGates(a),
    canExportPii: canExportPii(a),
    canManageClassroom: canManageClassroom(a),
    canManageQuests: canManageQuests(a),
    canReviewQuests: canReviewQuests(a),
    canPaymentDesk: canPaymentDesk(a),
    canPaymentRefund: canPaymentRefund(a),
    canCashierSettings: canCashierSettings(a),
    // Broadcast Editor+Owner; permanent ban = global team floor
    // (scoped moderators capped at 7 days in their category).
    canBroadcast: can(capActor(a), "broadcast"),
    canBanPermanent: isStaffActor(a),
  };
}

/** Henry decision: business settings are owner-only; operational
 *  settings are team (staff) work. Business = identity/brand,
 *  visibility/joining, gates, money promises (quota/referral),
 *  broadcast/recap cadence. Operational = moderation machinery
 *  (raid mode, watched words, AutoMod). */
export const BUSINESS_SETTING_FIELDS = [
  "name", "description", "description_pt", "cover_url", "logo_url", "tagline", "accent_color",
  "links", "about_media", "rules_pt", "welcome_message",
  "visibility", "join_mode", "posting_gate",
  "comment_min_level", "leaderboard_min_level",
  "quota_standard", "quota_premium", "quota_vip",
  "referral_enabled", "referral_reward_days",
  "broadcast_min_interval_hours", "recap_weekly_day", "recap_weekly_hour",
  // Stage 8 slice 2: level names/thresholds are an owner decision.
  "level_config",
] as const;

/** Business fields whose submitted value differs from current.
 *  Resending the saved value (the settings form always does) is not
 *  a change, so staff can save operational fields from the same form. */
export function businessSettingChanges(
  current: Record<string, unknown>, update: Record<string, unknown>,
): string[] {
  const boolFields = new Set(["referral_enabled"]);
  // Stored-null defaults the settings form resends as concrete values.
  const defaults: Record<string, unknown> = {
    cover_url: "", logo_url: "", tagline: "", accent_color: "", description_pt: "", posting_gate: "first-post",
    about_media: [],
    rules_pt: "", welcome_message: "",
    comment_min_level: 0, leaderboard_min_level: 0,
    quota_standard: 0, quota_premium: 0, quota_vip: 0,
    referral_reward_days: 30, broadcast_min_interval_hours: 72,
    recap_weekly_day: 1, recap_weekly_hour: 7,
  };
  return BUSINESS_SETTING_FIELDS.filter((field) => {
    const next = update[field];
    if (next === undefined) return false;
    // Level config compares canonically: stored JSON text (or empty =
    // defaults) vs the submitted object — resending the saved config
    // from the settings form is not a change staff must be blocked for.
    if (field === "level_config")
      return levelConfigJson(current[field]) !== levelConfigJson(next);
    // Links submit as an array; stored form is links_json text.
    if (field === "links")
      return communityLinksJson(current.links_json) !== communityLinksJson(next);
    // About gallery submits as an array; stored form is
    // about_media_json text (empty = no gallery). Canonical JSON
    // compare, so resending the saved gallery is not a change.
    if (field === "about_media")
      return serializeAboutMedia(parseAboutMedia(current.about_media_json))
        !== serializeAboutMedia(parseAboutMedia(next));
    const cur = boolFields.has(field)
      ? current[field] !== 0
      : current[field] ?? defaults[field] ?? "";
    return String(cur ?? "") !== String(next ?? "");
  });
}

export const isModeratorActor = (a: ActorContext) =>
  can(capActor(a), "moderation.queue");

/** Category scope: staff/admin/owner global; assigned moderator only
 *  global ('') or their category. Comments inherit the post category. */
export function canModerateCategory(a: ActorContext, categoryId: string | null | undefined): boolean {
  const actor = capActor(a);
  if (!can(actor, "moderation.queue")) return false;
  if (actor.role !== "moderator") return true; // owner/editor global
  const scopes = actor.categoryScopes ?? [];
  if (scopes.includes("")) return true; // global moderator
  return !!categoryId && scopes.includes(categoryId);
}

/** Ban duration (Henry 2026-12-18, Kontrak D §9.3): staff+ may ban
 *  a member permanently; only assigned moderators are capped at
 *  MODERATOR_BAN_MAX_DAYS. Reason/protection rules live in
 *  assertMemberActionAllowed + the callers. */
export const MODERATOR_BAN_MAX_DAYS = 7;
export function banLimitDays(a: ActorContext, requested?: number | null): number | null {
  if (isStaffActor(a)) return requested ?? null;
  if (!can(capActor(a), "member.ban")) throw new Error("Only moderators can ban members.");
  const days = requested ?? MODERATOR_BAN_MAX_DAYS;
  if (!Number.isFinite(days) || days <= 0 || days > MODERATOR_BAN_MAX_DAYS)
    throw new Error(`Moderators can ban for at most ${MODERATOR_BAN_MAX_DAYS} days; ask an editor or the owner for longer.`);
  return days;
}

/** Who is protected from a ban/remove/sanction by this actor
 *  (Kontrak D §9.3), by LIVE authority — never a mirror: non-owner staff+ cannot touch live team (staff+);
 *  moderators additionally cannot touch other moderators. The
 *  owner may act on anyone except the owner themself (callers
 *  already refuse owner/self targets). */
export async function protectedMemberIds(
  a: ActorContext, userIds: string[],
): Promise<Set<string>> {
  if (a.isOwner || !userIds.length) return new Set();
  const db = await getDb();
  const staff = new Set(await membershipStaffPersonIds(db));
  const out = new Set(userIds.filter((id) => staff.has(id)));
  if (!isStaffActor(a)) {
    for (let i = 0; i < userIds.length; i += 50) {
      const part = userIds.slice(i, i + 50);
      const rows = await db.prepare(
        `SELECT DISTINCT user_id FROM community_moderators
          WHERE community_id = ? AND user_id IN (${part.map(() => "?").join(",")})`,
      ).bind(COMMUNITY_ID, ...part).all<{ user_id: string }>()
        .catch(() => ({ results: [] as { user_id: string }[] }));
      for (const r of rows.results ?? []) out.add(r.user_id);
    }
  }
  return out;
}

export async function assertMemberActionAllowed(
  a: ActorContext, userId: string, verb: "ban" | "remove" | "sanction" | "lift a sanction on",
): Promise<void> {
  if (a.isOwner) return;
  const liveRole = await membershipRoleNumber(userId);
  const targetIsTeam = canRoleNumber(liveRole, "gate.view");
  if (isStaffActor(a)) {
    if (targetIsTeam)
      throw new Error(`Team members cannot ${verb} other team members; ask the owner.`);
    return;
  }
  // Moderator: never staff, never another moderator.
  if (targetIsTeam)
    throw new Error(`Moderators cannot ${verb} team members; ask an editor or the owner.`);
  const db = await getDb();
  const mod = await db.prepare(
    "SELECT 1 AS x FROM community_moderators WHERE community_id = ? AND user_id = ? LIMIT 1",
  ).bind(COMMUNITY_ID, userId).first<{ x: number }>().catch(() => null);
  if (mod)
    throw new Error(`Moderators cannot ${verb} other moderators; ask an editor or the owner.`);
}

export async function actorContext(
  userId: string, role = 0, knownOwnerId?: string | null,
): Promise<ActorContext> {
  const db = await getDb();
  const [ownerId, rows] = await Promise.all([
    // Pages/layout already loaded the community row; don't re-read it.
    knownOwnerId !== undefined ? Promise.resolve(knownOwnerId) : currentOwnerId(),
    db.prepare(
      `SELECT category_id FROM community_moderators
       WHERE community_id = ? AND user_id = ?`,
    ).bind(COMMUNITY_ID, userId)
      .all<{ category_id: string }>()
      .catch(() => ({ results: [] as { category_id: string }[] })),
  ]);
  return {
    userId,
    // Membership role number, passed live by callers.
    role,
    isOwner: isOwnerPerson(userId, ownerId),
    moderatorCategories: (rows.results ?? []).map((r) => r.category_id),
  };
}

export interface AdminCandidate {
  user_id: string; email: string; display_name: string;
  role: string; is_owner: number; is_admin: number;
}

/** Transfer-ownership candidates / admin list in ONE query
 *  (pagination phase 3): active members whose membership role is
 *  admin, plus the owner — the same set the members list marks
 *  is_admin. Replaces Settings paging through every member @100.
 *  Needs a manage-routes action (members "admin-list") to be
 *  reachable from Manage; see SettingsTab fallback. */
export async function listAdmins(): Promise<AdminCandidate[]> {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT m.user_id, m.email,
            COALESCE(p.display_name, '') AS display_name, m.role,
            (m.user_id = (SELECT owner_user_id FROM community WHERE id = m.community_id)) AS is_owner,
            1 AS is_admin
     FROM community_memberships m
     LEFT JOIN community_profiles p ON p.user_id = m.user_id
     WHERE m.community_id = ? AND m.status = 'active'
       AND (m.role = 'editor' OR m.user_id = (SELECT owner_user_id FROM community WHERE id = m.community_id))
     ORDER BY display_name ASC, m.email ASC, m.user_id ASC`,
  ).bind(COMMUNITY_ID).all<AdminCandidate>();
  return rows.results ?? [];
}
export const listTransferCandidates = listAdmins;

export async function listModerators() {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT m.user_id, m.category_id, m.assigned_by, m.created_at,
            COALESCE(p.display_name, '') AS display_name,
            COALESCE(mem.email, '') AS email,
            COALESCE(c.label, '') AS category_label
     FROM community_moderators m
     LEFT JOIN community_profiles p ON p.user_id = m.user_id
     LEFT JOIN community_memberships mem
       ON mem.community_id = m.community_id AND mem.user_id = m.user_id
     LEFT JOIN community_categories c ON c.id = m.category_id
     WHERE m.community_id = ? ORDER BY m.created_at ASC`,
  ).bind(COMMUNITY_ID).all();
  return rows.results ?? [];
}

/** Assign/remove a moderator. Admin/owner only: handing out power is
 *  itself a privileged act and is audited with a reason. */
export async function setModerator(
  actor: ActorContext, userId: string, categoryId: string, assign: boolean, reason = "",
) {
  if (!canManageClassroom(actor)) throw new Error("Only an editor or the owner can assign moderators.");
  if (userId === actor.userId && !assign && !actor.isOwner)
    throw new Error("You cannot remove your own moderator assignment.");
  const db = await getDb();
  const member = await db.prepare(
    "SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<{ status: string }>();
  if (!member || member.status !== "active") throw new Error("Moderators must be active members.");
  let categoryLabel = "";
  if (categoryId) {
    const cat = await db.prepare("SELECT id, label FROM community_categories WHERE community_id = ? AND id = ?")
      .bind(COMMUNITY_ID, categoryId).first<{ id: string; label: string }>();
    if (!cat) throw new Error("Category not found.");
    categoryLabel = cat.label ?? "";
  }
  if (assign) {
    await db.prepare(
      `INSERT OR IGNORE INTO community_moderators
         (community_id, user_id, category_id, assigned_by, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).bind(COMMUNITY_ID, userId, categoryId, actor.userId, new Date().toISOString()).run();
  } else {
    await db.prepare(
      "DELETE FROM community_moderators WHERE community_id = ? AND user_id = ? AND category_id = ?",
    ).bind(COMMUNITY_ID, userId, categoryId).run();
  }
  await logAdmin(actor.userId, assign ? "moderator.assign" : "moderator.remove",
    userId, categoryId ? `category:${categoryId}` : "global", reason);
  const scope = categoryId
    ? `for the ${categoryLabel || "assigned"} category` : "for all categories";
  const subject = assign
    ? `You are now a moderator ${scope}` : `Moderator role removed ${scope}`;
  const body = (assign
    ? `You were assigned as a moderator ${scope}. You can review reported and held content${categoryId ? " in that category" : ""} from Manage.`
    : `Your moderator assignment ${scope} was removed.`)
    + (reason.trim() ? ` Reason: ${reason.trim()}` : "");
  await notifyEvent({
    kind: "moderation", actorId: actor.userId === userId ? "system" : actor.userId,
    recipients: [{ user_id: userId, email: await emailForUser(userId).catch(() => "") }],
    text: body, href: `${COMMUNITY_PATH}/manage#overview`,
    email: {
      subject, body,
      ctaLabel: "Open Manage", ctaPath: `${COMMUNITY_PATH}/manage#overview`,
    },
    emailKind: assign ? "moderator_assigned" : "moderator_removed",
    dedupeKey: `moderator:${assign ? "assigned" : "removed"}:${userId}:${categoryId || "global"}:${new Date().toISOString().slice(0, 10)}`,
  }).catch(() => {});
  return listModerators();
}

// ---------- Warn / mute / timeout ----------

export type SanctionKind = "warn" | "mute" | "timeout";
export const SANCTION_DURATIONS: Record<SanctionKind, (number | null)[]> = {
  warn: [null],
  mute: [1, 24, 168],
  timeout: [1, 24, 168],
};

export async function activeSanctions(userId: string) {
  const db = await getDb();
  const rows = await db.prepare(
    `SELECT id, kind, reason, actor, expires_at, revoked_at, created_at
     FROM community_member_sanctions
     WHERE community_id = ? AND user_id = ? AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > ?)
     ORDER BY created_at DESC`,
  ).bind(COMMUNITY_ID, userId, new Date().toISOString())
    .all<{ id: string; kind: SanctionKind; reason: string; actor: string; expires_at: string | null; revoked_at: string | null; created_at: string }>()
    .catch(() => ({ results: [] as never[] }));
  return rows.results ?? [];
}

/** Write gate: mute blocks posting/commenting; timeout also blocks
 *  likes and quest submissions. Warn never blocks. Staff/owner exempt
 *  from being sanctioned at all (enforced at issue time). */
export async function assertNotSanctioned(userId: string, action: "write" | "interact"): Promise<void> {
  const sanctions = await activeSanctions(userId);
  const hit = sanctions.find((s) => s.kind === "timeout" || (action === "write" && s.kind === "mute"));
  if (!hit) return;
  const until = hit.expires_at ? ` until ${fullDateTime(hit.expires_at)}` : "";
  throw new Error(hit.kind === "timeout"
    ? `You are on a timeout${until}. ${hit.reason}`.trim()
    : `You are muted${until}. ${hit.reason}`.trim());
}

export async function issueSanction(
  actor: ActorContext, userId: string, kind: SanctionKind,
  durationHours: number | null, reason: string,
) {
  if (!isModeratorActor(actor)) throw new Error("Only moderators can warn, mute, or timeout members.");
  if (!reason.trim()) throw new Error("A reason is required so the member and audit log know why.");
  if (!SANCTION_DURATIONS[kind].includes(durationHours))
    throw new Error(`Choose a ${kind} duration: ${SANCTION_DURATIONS[kind].map((d) => d === null ? "record only" : `${d}h`).join(", ")}.`);
  const ownerId = await currentOwnerId();
  if (userId === ownerId) throw new Error("The community owner cannot be sanctioned.");
  if (userId === actor.userId) throw new Error("You cannot sanction yourself.");
  const db = await getDb();
  const target = await db.prepare(
    "SELECT status FROM community_memberships WHERE community_id = ? AND user_id = ?",
  ).bind(COMMUNITY_ID, userId).first<{ status: string }>();
  if (!target) throw new Error("Member not found.");
  // §9.3 protection by live role: non-owner staff cannot sanction
  // team; moderators cannot sanction staff or other moderators.
  await assertMemberActionAllowed(actor, userId, "sanction");
  const id = crypto.randomUUID();
  const expires = durationHours ? new Date(Date.now() + durationHours * 3600000).toISOString() : null;
  await db.prepare(
    `INSERT INTO community_member_sanctions
       (id, community_id, user_id, kind, reason, actor, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, COMMUNITY_ID, userId, kind, reason.trim(), actor.userId, expires, new Date().toISOString()).run();
  await logAdmin(actor.userId, `member.${kind}`, userId,
    durationHours ? `${durationHours}h` : "record", reason.trim());
  const label = kind === "warn" ? "You received a warning" : kind === "mute" ? "You are muted" : "You are on a timeout";
  const duration = durationHours === 1 ? "1 hour"
    : durationHours === 24 ? "1 day"
    : durationHours === 168 ? "7 days"
    : durationHours ? `${durationHours} hours` : "";
  const effect = kind === "warn"
    ? "This warning is recorded on your account; it does not block you from participating."
    : kind === "mute"
      ? `You cannot post or comment for ${duration}, until ${fullDateTime(expires)}.`
      : `You cannot post, comment, like, or submit quests for ${duration}, until ${fullDateTime(expires)}.`;
  const body = `${label}. Reason: ${reason.trim()} ${effect}`;
  await notifyEvent({
    kind: "moderation", actorId: actor.userId,
    recipients: [{ user_id: userId, email: await emailForUser(userId).catch(() => "") }],
    text: body,
    href: COMMUNITY_PATH,
    email: { subject: label, body },
    emailKind: `sanction_${kind}`,
    dedupeKey: `sanction:${id}`,
  }).catch(() => {});
  return { id, kind, expires_at: expires };
}

export async function revokeSanction(actor: ActorContext, sanctionId: string, reason = "") {
  if (!isModeratorActor(actor)) throw new Error("Only moderators can lift sanctions.");
  const db = await getDb();
  const row = await db.prepare(
    "SELECT user_id, kind, reason, expires_at FROM community_member_sanctions WHERE community_id = ? AND id = ? AND revoked_at IS NULL",
  ).bind(COMMUNITY_ID, sanctionId).first<{ user_id: string; kind: string; reason: string; expires_at: string | null }>();
  if (!row) throw new Error("Sanction not found or already lifted.");
  // Lifting follows the same §9.3 protection as issuing: a moderator
  // must not lift a sanction on staff/another moderator, nor staff
  // one on team — only the owner crosses that line.
  await assertMemberActionAllowed(actor, row.user_id, "lift a sanction on");
  await db.prepare(
    "UPDATE community_member_sanctions SET revoked_at = ?, revoked_by = ? WHERE id = ?",
  ).bind(new Date().toISOString(), actor.userId, sanctionId).run();
  await logAdmin(actor.userId, `member.${row.kind}-lifted`, row.user_id, sanctionId, reason);
  const kindLabel = row.kind === "warn" ? "warning"
    : row.kind === "mute" ? "mute" : row.kind === "timeout" ? "timeout" : row.kind;
  const liftedBody = `Your ${kindLabel} was lifted${row.expires_at ? ` before its end on ${fullDateTime(row.expires_at)}` : ""}. You can participate normally again.`
    + (row.reason ? ` Original reason: ${row.reason}` : "")
    + (reason.trim() ? ` Lifted because: ${reason.trim()}` : "");
  await notifyEvent({
    kind: "moderation", actorId: actor.userId === row.user_id ? "system" : actor.userId,
    recipients: [{ user_id: row.user_id, email: await emailForUser(row.user_id).catch(() => "") }],
    text: liftedBody, href: COMMUNITY_PATH,
    email: {
      subject: `Your ${kindLabel} was lifted`,
      body: liftedBody,
    },
    emailKind: "sanction_lifted",
    dedupeKey: `sanction-lifted:${sanctionId}`,
  }).catch(() => {});
  return { ok: true };
}
