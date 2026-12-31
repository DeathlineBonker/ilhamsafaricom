// THE one Manage dispatch + route registry (Kontrak H §3b): both
// doors are built from MANAGE_ROUTE_REGISTRY below — the EmDash
// plugin routes in plugin.ts (host permission only; input is
// validated ONCE here in dispatch, no second zod at the host door)
// and the site door POST /api/community/manage/<route> so BA-only
// staff / assigned moderators (no EmDash session) can use Manage.
// Handler logic exists in this file only; there is no second copy
// to drift. Website-only routes carry their reason in the registry.
//
// Base gates below are what the plugin host used to provide via
// route `permission` (kept on the plugin door, so it can only
// narrow):
//   - summary/moderation/moderate/members: content:read host floor,
//     handler already enforced moderator+ -> base "moderator".
//   - update: handler already enforced staff+ -> base "staff".
//   - overview/tiers/invites/events/quests/resources/categories:
//     plugins:manage host gate, handlers had NO base check -> base
//     "staff" here (owner/admin/staff-20; assigned moderators
//     excluded). Classroom is the exception (Henry 2026-12-17):
//     classroom manager = EmDash Editor (40)+, so its base gate is
//     the classroom.manage capability (owner/admin/editor), NOT
//     generic staff. Owner-only sub-checks (money, gates, business
//     settings, paid invites) and PII-export admin check are copied
//     unchanged from the handlers.
// Actor identity: `actorUser.id` is the canonical personId (site
// route resolves locals.viewer.personId / legacy locals.user.id;
// plugin door passes ctx.user.id); `role` is effectiveRole /
// ctx.user.role. actorContext() then adds owner + assigned-moderator
// categories from the DB. No email-as-id or "admin" fallback: a door
// without a person id is 401, never a synthetic actor.
import { canRoleNumber } from "./capability";
import {
  CATEGORIES_ROUTE,
  CLASSROOM_ROUTE,
  COMMUNITY_PATH,
  EVENTS_ROUTE,
  INVITES_ROUTE,
  MEMBERS_ROUTE,
  MODERATE_ROUTE,
  MODERATION_ROUTE,
  OVERVIEW_ROUTE,
  QUESTS_ROUTE,
  RESOURCES_ROUTE,
  ANALYTICS_ROUTE,
  SUMMARY_ROUTE,
  TIERS_ROUTE,
  UPDATE_ROUTE,
} from "./constants";
import {
  categoryInputSchema,
  classroomInputSchema,
  normalizeGateTierAlias,
  resolveGate,
  criticalChanges,
  eventInputSchema,
  inviteInputSchema,
  analyticsInputSchema,
  membersInputSchema,
  moderationInputSchema,
  moderationQueueInputSchema,
  overviewInputSchema,
  questInputSchema,
  resourceInputSchema,
  safeErrorMessage,
  summaryInputSchema,
  TIER_LABELS,
  tierInputSchema,
  type TierSlot,
  updateInputSchema,
} from "./rules";
import {
  actorContext,
  businessSettingChanges,
  canExportPii,
  canManageClassroom,
  canSetGate,
  canViewGates,
  capabilitiesFor,
  canManageQuests, canPaymentDesk, canPaymentRefund, isAdminActor,
  isModeratorActor,
  isStaffActor,
  type ActorContext,
} from "./admin-team";
import { longDate, sha256 } from "../../../src/lib/format";
import { purgeCategoryCaches } from "./shared-cache";

const store = () => import("./store");
const feed = () => import("./feed");
const tiers = () => import("./tiers");
const invites = () => import("./invites");
const emailModule = () => import("./email");
/** Path+query from a possibly-absolute manage URL, for the shared
 *  email template (origin is resolved once in email.ts). */
function emailPath(link: string): string {
  try { const u = new URL(link); return `${u.pathname}${u.search}`; }
  catch { return link; }
}
function emailOrigin(link: string): string | undefined {
  try { return new URL(link).origin; } catch { return undefined; }
}
/** Display name of the acting inviter, "" when unknown (never invented). */
async function actorDisplayName(userId: string): Promise<string> {
  try {
    const st = await store();
    const db = await st.getDb();
    const row = await db.prepare(
      "SELECT display_name FROM community_profiles WHERE user_id = ?",
    ).bind(userId).first<{ display_name: string }>();
    return row?.display_name?.trim() ?? "";
  } catch { return ""; }
}
/** Invite email body: who invited, which plan, how long, link expiry.
 *  Only facts the invite row actually carries. */
function inviteEmailBody(opts: {
  brand: string; inviterName: string; resent?: boolean;
  tier: string; durationDays: number | null; expiresAt: string | null;
}): string {
  const plan = TIER_LABELS[opts.tier as TierSlot] ?? opts.tier;
  const lines: string[] = [];
  lines.push(opts.inviterName
    ? `${opts.inviterName} ${opts.resent ? "resent your invitation" : "invited you"} to join ${opts.brand}.`
    : `You have been invited to join ${opts.brand}.`);
  if (opts.tier === "standard") {
    lines.push(`Plan: ${plan} (free).`);
  } else {
    const duration = opts.durationDays === null ? "lifetime access"
      : opts.durationDays === 365 ? "1 year of access"
      : `${opts.durationDays} days of access`;
    lines.push(`Plan: ${plan}, with ${duration} included when you join.`);
  }
  lines.push(opts.expiresAt
    ? `This invitation link expires on ${longDate(opts.expiresAt)}.`
    : "This invitation link has no expiry date.");
  return lines.join("\n\n");
}
/** Human description of a critical setting change, old -> new. */
function criticalChangeLines(
  current: { visibility: string; join_mode: string },
  critical: Record<string, string>,
): string[] {
  const visibility = (v: string) => v === "private"
    ? "Private (members only)" : "Public (anyone can see it)";
  const joinMode = (v: string) => v === "invite"
    ? "Invite only" : "Open (anyone can join)";
  const lines: string[] = [];
  if (critical.visibility)
    lines.push(`Community visibility: ${visibility(current.visibility)} -> ${visibility(critical.visibility)}`);
  if (critical.join_mode)
    lines.push(`Joining: ${joinMode(current.join_mode)} -> ${joinMode(critical.join_mode)}`);
  return lines;
}
const classroom = () => import("./classroom");
const members = () => import("./members");
const events = () => import("./events");
const gamification = () => import("./gamification");
const reviews = () => import("./reviews");
const resources = () => import("./resources");
const adminTeam = () => import("./admin-team");

export interface ManageActorUser {
  id: string;
  role: number;
  email?: string | null;
}

export interface ManageEmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface ManageRouteDeps {
  /** Mailketing seam from the site route, payment-desk only.
   *  Invite + setting confirmation queue via the community outbox
   *  (Batch 3) and no longer need this direct seam. */
  sendEmail?: (msg: ManageEmailMessage) => Promise<unknown>;
  /** Absolute-URL builder (plugin ctx.url equivalent). */
  url?: (path: string) => string;
  /** Test seam: resolve owner/moderator context without the DB. */
  resolveActor?: (user: ManageActorUser) => Promise<ActorContext>;
  /** Slice B: status cron terdaftar dibaca site door dari tabel host
   *  (guard A0: plugin tidak membaca tabel core EmDash). Absent =
   *  belum terbukti (null), bukan dikarang. */
  cronStatus?: () => Promise<Record<string, {
    registered: boolean; enabled: boolean;
    lastRunAt: string | null; nextRunAt: string | null; error?: string;
  }>>;
}

export class ManageRouteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ManageRouteError";
    this.status = status;
  }
}

/** Stage 8 slice 1 (Manage jujur): a known mutation missing its
 *  required fields is an honest error, never a fallthrough to the
 *  list/read answer that the UI would toast as "saved". Read/list
 *  actions stay explicit per route below. */
function requireManageFields(body: any, action: string, fields: string[]): void {
  const missing = fields.filter((f) => {
    const v = body?.[f];
    return v === undefined || v === null || v === ""
      || (Array.isArray(v) && v.length === 0);
  });
  if (missing.length)
    throw new ManageRouteError(400,
      `Missing required field(s) for ${action}: ${missing.join(", ")}. Nothing was saved.`);
}
function unknownManageAction(route: string, action: unknown): never {
  throw new ManageRouteError(400,
    `Unknown ${route} action: ${String(action ?? "(none)")}. Nothing was saved.`);
}

export type ManageAccess = "moderator" | "team" | "classroom";

export interface ManageRouteDef {
  /** Base gate: "moderator" = Moderator+ (incl. scoped) for
   *  review/moderation; "team" = global team floor (Owner/Editor/
   *  global Moderator); "classroom" = Editor+Owner (classroom,
   *  calendar). Quest mutations re-check quest.manage inside. */
  access: ManageAccess;
  /** Input schema parsed ONCE in dispatch, derived from
   *  MANAGE_ACTIONS (rules.ts). Absent only for payment-desk,
   *  whose actions payment owns and validates at its desk door. */
  input?: { parse: (input: unknown) => any };
  /** Why this route is website-only (all Manage routes are; the
   *  field records the specific reason where it is not obvious). */
  websiteOnly?: string;
}

/** THE Manage route registry: 15 routes, one door (the site route).
 *  Adding a route = one entry here + one switch case. */
export const MANAGE_ROUTE_REGISTRY = {
  // Assigned (category) moderators are ordinary members in EmDash;
  // the base gate enforces moderator/staff so they can reach Manage.
  [SUMMARY_ROUTE]: { access: "moderator", input: summaryInputSchema },
  [OVERVIEW_ROUTE]: { access: "team", input: overviewInputSchema },
  // Operational settings are team work (staff 20); business settings
  // are owner-only inside the handler. Host permission is the member
  // floor; the base gate enforces staff.
  [UPDATE_ROUTE]: { access: "team", input: updateInputSchema },
  [MODERATION_ROUTE]: { access: "moderator", input: moderationQueueInputSchema },
  [MODERATE_ROUTE]: { access: "moderator", input: moderationInputSchema },
  [CATEGORIES_ROUTE]: { access: "team", input: categoryInputSchema },
  [TIERS_ROUTE]: { access: "team", input: tierInputSchema },
  [INVITES_ROUTE]: { access: "team", input: inviteInputSchema },
  // Classroom manager = EmDash Editor (40): content:edit_any is the
  // host permission at exactly that threshold; the base gate
  // re-checks classroom.manage so the owner passes on identity.
  [CLASSROOM_ROUTE]: { access: "classroom", input: classroomInputSchema },
  [MEMBERS_ROUTE]: { access: "moderator", input: membersInputSchema },
  [EVENTS_ROUTE]: { access: "classroom", input: eventInputSchema },
  [QUESTS_ROUTE]: { access: "moderator", input: questInputSchema },
  [RESOURCES_ROUTE]: { access: "team", input: resourceInputSchema },
  // Payment desk (Tahap 4 §3.3): team vs owner-identity (refund,
  // cashier settings) enforced inside payment's public desk door.
  // Analytics settings carry provider secrets: owner-only inside
  // the handler; team base gate keeps members out entirely.
  [ANALYTICS_ROUTE]: {
    access: "team", input: analyticsInputSchema,
    websiteOnly: "Analytics config/report is owner work in Manage Settings; secrets never render in EmDash admin.",
  },
  "payment-desk": {
    access: "team",
    websiteOnly: "Cashier desk is team work in Manage (incl. BA-only staff); the EmDash admin host is the internal CMS surface, not a second cashier desk.",
  },
} as const satisfies Record<string, ManageRouteDef>;

export type ManageRoute = keyof typeof MANAGE_ROUTE_REGISTRY;
export const MANAGE_ROUTES = Object.keys(MANAGE_ROUTE_REGISTRY) as ManageRoute[];
/** Derived view of the registry base gates (one source, not a
 *  second table). */
export const MANAGE_ROUTE_ACCESS = Object.fromEntries(
  Object.entries(MANAGE_ROUTE_REGISTRY).map(([route, def]) => [route, def.access]),
) as Record<ManageRoute, ManageAccess>;

const DENIED_MESSAGE: Record<string, string> = {
  [SUMMARY_ROUTE]: "Team and moderators only.",
  [MEMBERS_ROUTE]: "Team and moderators only.",
  [MODERATION_ROUTE]: "Moderators only.",
  [MODERATE_ROUTE]: "Moderators only.",
  [RESOURCES_ROUTE]: "Only the team can view access gates.",
  [CLASSROOM_ROUTE]: "Editors and the owner only.",
  [EVENTS_ROUTE]: "Editors and the owner only.",
  [QUESTS_ROUTE]: "Moderators, editors and the owner only.",
};

export function canAccessManageRoute(route: string, actor: ActorContext): boolean {
  const access = (MANAGE_ROUTE_REGISTRY as Record<string, ManageRouteDef>)[route]?.access;
  if (!access) return false;
  return access === "moderator" ? isModeratorActor(actor)
    : access === "classroom" ? canManageClassroom(actor)
    : isStaffActor(actor);
}

export async function handleManageRoute(
  route: string,
  input: unknown,
  actorUser: ManageActorUser | null | undefined,
  deps: ManageRouteDeps = {},
): Promise<unknown> {
  const def = (MANAGE_ROUTE_REGISTRY as Record<string, ManageRouteDef>)[route];
  if (!def) throw new ManageRouteError(404, "Unknown Manage route.");
  if (!actorUser?.id)
    throw new ManageRouteError(401, "Sign in first.");
  const user: ManageActorUser = {
    id: String(actorUser.id),
    role: actorUser.role ?? 0,
    email: actorUser.email ?? null,
  };
  const actor = deps.resolveActor
    ? await deps.resolveActor(user)
    : await actorContext(user.id, user.role);
  if (!canAccessManageRoute(route, actor))
    throw new ManageRouteError(403, DENIED_MESSAGE[route] ?? "Team only.");
  // Validated once, here (registry input schema).
  const body = (def.input ? def.input.parse(input ?? {}) : (input ?? {})) as any;
  const url = deps.url ?? ((path: string) => path);
  const sendEmail = deps.sendEmail;

  switch (route as ManageRoute) {
    case ANALYTICS_ROUTE: {
      if (!actor.isOwner)
        throw new ManageRouteError(403, "Only the community owner can manage analytics.");
      const analytics = await import("../../analytics/src/public");
      const action = String(body.action ?? "view");
      if (action === "view") return analytics.analyticsOwnerView();
      if (action === "save") {
        try { return await analytics.analyticsSaveSettings(body.settings ?? {}); }
        catch (e) { throw new ManageRouteError(400,
          e instanceof Error ? e.message : "Analytics settings refused."); }
      }
      if (action === "report")
        return analytics.analyticsReport(Number(body.days ?? 30));
      if (action === "test") return analytics.analyticsTestEvent();
      return unknownManageAction("analytics", action);
    }
    // --- Payment desk (Tahap 4 §3.3), delimited slice: one case
    // delegating to payment-adapter -> payment public desk door.
    case "payment-desk": {
      const { handlePaymentDesk } = await import("./payment-adapter");
      try {
        return await handlePaymentDesk(
          { id: user.id, role: user.role, isOwner: actor.isOwner, isAdmin: isAdminActor(actor),
            canMarkPaid: canPaymentDesk(actor), canRefund: canPaymentRefund(actor) },
          body, { sendEmail });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Payment desk request failed.";
        throw new ManageRouteError(message.startsWith("Only ") ? 403 : 400, message);
      }
    }
    case SUMMARY_ROUTE: {
      const st = await store();
      // Decisions, finished server-side: the UI reads these answers
      // and must not re-derive authority from role/capability rows.
      const capabilities = capabilitiesFor(actor);
      const decisions = {
        is_owner: actor.isOwner,
        is_admin: isAdminActor(actor),
        is_moderator: isModeratorActor(actor),
        // Assigned moderator without staff capabilities.
        assigned_moderator: isModeratorActor(actor) && !capabilities.canViewGates,
        can_export: canExportPii(actor),
        ...capabilities,
      };
      return { ...(await st.getSummary()), viewer_role: actor.role, viewer_id: actor.userId,
        is_owner: decisions.is_owner, is_admin: decisions.is_admin,
        is_moderator: decisions.is_moderator,
        moderator_categories: actor.moderatorCategories,
        can_export: decisions.can_export, capabilities, decisions };
    }
    case OVERVIEW_ROUTE: {
      // Base "staff" above is the dispatch gate; the plugin door
      // additionally keeps its plugins:manage host permission.
      const actorId = user.id;
      const reason = String(body.reason ?? "");
      const overviewAction = body.action === undefined ? "" : String(body.action);
      if (!["", "email-status", "email-requeue", "cleanup-orphans",
        "reviews", "review-status", "log"].includes(overviewAction))
        unknownManageAction("overview", body.action);
      if (overviewAction === "review-status")
        requireManageFields(body, "review-status", ["id", "status"]);
      // Slice B status outbox owner (kontrak tulang §3.5/§3.6):
      // pending/sent/failed/stale per outbox, umur tertua, drain
      // terakhir, cron terdaftar, daftar persis gerbang §8 sebelum
      // drain pertama. Owner saja; requeue failed/stale owner saja.
      if (body.action === "email-status" || body.action === "email-requeue") {
        if (!actor.isOwner)
          throw new ManageRouteError(403, "Only the community owner can view email outbox status.");
        const email = await import("./email");
        const adapter = await import("./payment-adapter");
        if (body.action === "email-requeue") {
          const scope = String(body.scope ?? "");
          const id = typeof body.id === "string" && body.id ? body.id.slice(0, 100) : undefined;
          const requeued = scope === "payment"
            ? await adapter.requeueCashierEmail(id)
            : scope === "community"
              ? await email.requeueCommunityOutbox({ id })
              : (() => { throw new ManageRouteError(400, "Scope must be community or payment."); })();
          return { ok: true, scope, requeued };
        }
        // Payment failure is explicit, never a silently empty row:
        // a swallowed error here hid a broken payment outbox.
        let payment = null;
        let paymentError: string | null = null;
        const [community] = await Promise.all([
          email.communityOutboxStatus(undefined,
            { heldPage: Number(body.community_held_page ?? 1) || 1 }),
          adapter.cashierEmailStatus(
            { heldPage: Number(body.payment_held_page ?? 1) || 1 })
            .then((s) => { payment = s; })
            .catch((e: unknown) => {
              paymentError = e instanceof Error ? e.message : String(e);
            }),
        ]);
        const cronError = (error: string) => ({
          "email-outbox-drain": { registered: false, enabled: false,
            lastRunAt: null, nextRunAt: null, error },
          "payment-cashier": { registered: false, enabled: false,
            lastRunAt: null, nextRunAt: null, error },
        });
        const cron = deps.cronStatus
          ? await deps.cronStatus().catch((e: unknown) =>
              cronError(e instanceof Error ? e.message : String(e)))
          : cronError("cron status not provided by site door");
        return { community, payment, paymentError, cron };
      }
      if (body.action === "cleanup-orphans") {
        const out = await (await import("./uploads")).cleanupOrphanUploads(body.dry_run === true);
        if (!out.dry_run) await (await members()).logAdmin(actorId, "storage.cleanup-orphans", `${out.deleted} files`, `scanned ${out.scanned}`, reason);
        return out;
      }
      return body.action === "reviews"
        ? (await reviews()).listReviews(true, "top", Number(body.page ?? 1) || 1)
        : body.action === "review-status" && body.id
          ? (await reviews()).setReviewStatus(body.id, body.status === "hidden" ? "hidden" : "visible", actorId, reason)
          : body.action === "log"
            ? (await store()).adminLogPage(Number(body.page ?? 1) || 1, String(body.filter ?? ""))
            : (await store()).overviewStats();
    }
    case UPDATE_ROUTE: {
      const update = body;
      const st = await store();
      if (!isStaffActor(actor))
        throw new Error("Staff only.");
      const current = (await st.getSummary()).community;
      if (!actor.isOwner) {
        const changed = businessSettingChanges(
          current as unknown as Record<string, unknown>,
          update as unknown as Record<string, unknown>);
        if (changed.length)
          throw new Error(
            `Only the community owner can change business settings (${changed.join(", ")}). Operational settings (raid mode, watched words, AutoMod) are open to staff.`);
      }
      const critical = criticalChanges(current, update);
      if (!Object.keys(critical).length) return st.updateCommunity(update, user.id, String(body.reason ?? ""));
      // Visibility/joining: owner only + emailed confirmation
      // (non-owners already rejected above as business change).
      const email = String(user.email ?? "");
      if (!email) throw new Error("Your account has no email for confirmation.");
      const token = await st.createSettingConfirmation(critical, user.id, email);
      const link = url(`${COMMUNITY_PATH}/confirm-setting?token=${token}`);
      const desc = criticalChangeLines(current, critical).join("\n");
      // Outbox + shared template (Batch 3): recorded, retried,
      // escaped — never a direct send. Dedupe hashes the token.
      const dedupe = (await sha256(token)).slice(0, 32);
      const queued = await (await emailModule()).enqueueManageEmail({
        to: email, userId: user.id, kind: "setting-confirm",
        subject: "Confirm community setting change",
        heading: "Confirm community setting change",
        body: `Please confirm this community setting change:\n\n${desc}\n\nThe confirmation link works for 30 minutes. Nothing changes until you confirm.\n\nIf you did not request it, ignore this email.`,
        ctaLabel: "Confirm change", ctaPath: emailPath(link),
        dedupeKey: `setting-confirm:${dedupe}`, origin: emailOrigin(link),
      });
      if (!queued) throw new Error("Confirmation email could not be queued. Nothing was saved.");
      // Non-critical fields save now; critical ones stay until confirmed.
      const saved = await st.updateCommunity({ ...update, visibility: undefined, join_mode: undefined }, user.id, String(body.reason ?? ""));
      return { ...saved, pending_confirmation: critical };
    }
    case MODERATION_ROUTE: {
      if (!isModeratorActor(actor)) throw new Error("Moderators only.");
      if (body.action !== undefined && body.action !== "hidden")
        unknownManageAction("moderation", body.action);
      const f = await feed();
      return body.action === "hidden"
        ? f.hiddenContent(Number(body.page ?? 1) || 1, actor)
        : f.moderationQueue(Number(body.page ?? 1) || 1, actor);
    }
    case MODERATE_ROUTE: {
      const i = body;
      const f = await feed();
      const actorId = user.id;
      if (!isModeratorActor(actor)) throw new Error("Moderators only.");
      if (i.action === "signal-dismiss") requireManageFields(i, i.action, ["target_id"]);
      else if (i.action === "bulk-approve" || i.action === "bulk-hide")
        requireManageFields(i, i.action, ["items"]);
      else if (i.action !== "hidden")
        requireManageFields(i, i.action, ["target_type", "target_id"]);
      if (i.action === "hidden") return f.hiddenContent(i.page ?? 1, actor);
      if (i.action === "signal-dismiss" && i.target_id) {
        // Identity evidence is staff/global-moderator territory:
        // category-scoped moderators cannot dismiss evasion signals.
        if (!isStaffActor(actor) && !actor.moderatorCategories.includes(""))
          throw new Error("Only staff can dismiss identity review signals.");
        const out = await (await import("./evasion")).resolveReviewSignal(i.target_id, actorId, i.reason ?? "");
        return { ...out, queue: await f.moderationQueue(1, actor) };
      }
      if ((i.action === "bulk-approve" || i.action === "bulk-hide") && i.items?.length)
        return f.moderateBulk(i.action === "bulk-approve" ? "approve" : "hide", i.items, actorId,
          { reason: i.reason, actorContext: actor });
      return f.moderate(i.action as never, i.target_type, i.target_id, actorId,
        { reason: i.reason, actorContext: actor });
    }
    case TIERS_ROUTE: {
      const i = body;
      const t = await tiers();
      const actorId = user.id;
      const isOwner = actor.isOwner;
      if ((i.action === "update" || i.action === "offer-upsert" || i.action === "offer-delete" || i.action === "assign" || i.action === "revoke-tier" || i.action === "override" || i.action === "revoke") && !isOwner)
        throw new Error("Only the community owner can change billing/plans");
      if (i.action === "update") requireManageFields(i, i.action, ["slot"]);
      else if (i.action === "offer-upsert") {
        requireManageFields(i, i.action, ["slot", "price_idr"]);
        if (i.price_idr <= 0)
          throw new ManageRouteError(400,
            "Offer price must be above Rp0 — deactivate the offer instead. Nothing was saved.");
      }
      else if (i.action === "offer-delete") requireManageFields(i, i.action, ["offer_id"]);
      else if (i.action === "revoke-tier") requireManageFields(i, i.action, ["user_id"]);
      else if (i.action === "assign") requireManageFields(i, i.action, ["slot", "user_id"]);
      else if (i.action === "override" || i.action === "revoke")
        requireManageFields(i, i.action, ["user_id", "resource_type", "resource_id"]);
      else if (i.action !== "list") unknownManageAction("tiers", i.action);
      if (i.action === "list")
        return { tiers: await t.listTiers(), offers: await t.listOffers() };
      if (i.action === "offer-upsert" && i.slot && i.price_idr !== undefined) {
        // Offer duration is explicit: days or null (lifetime offer).
        if (i.duration_days === undefined)
          throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
        return { tiers: await t.listTiers(), offers: await t.upsertOffer({ id: i.offer_id, tier: i.slot, duration_days: i.duration_days, price_idr: i.price_idr, active: i.active }, actorId, String((i as any).reason ?? "")) };
      }
      if (i.action === "offer-delete" && i.offer_id)
        return { tiers: await t.listTiers(), offers: await t.deleteOffer(i.offer_id, actorId, String((i as any).reason ?? "")) };
      // Fase 2 disatukan: revoke-tier is not a second semantics —
      // it is assign Standard immediate through the one door
      // (ends paid + scheduled paid access now, refund manual),
      // returning the same before/after/explanation as assign.
      if (i.action === "revoke-tier" && i.user_id)
        return t.assignTier(i.user_id, "standard", null, actorId, "immediate", String((i as any).reason ?? ""));
      if (i.action === "update" && i.slot)
        return t.updateTier(i.slot, i, actorId, String((i as any).reason ?? ""));
      if (i.action === "assign" && i.slot && i.user_id) {
        // No silent lifetime: paid assign requires a chosen duration.
        if (i.slot !== "standard" && i.duration_days === undefined)
          throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
        // Standard needs the explicit choice (Fase 1 satu pintu):
        // scheduled = at expiry, immediate = end paid access now.
        // No default here — a surface that forgets the mode must
        // fail loudly, never promise "now" and schedule.
        if (i.slot === "standard" && i.mode === undefined)
          throw new ManageRouteError(400,
            "Choose when Standard starts: mode \"scheduled\" (at expiry) or \"immediate\" (end paid access now). Nothing was saved.");
        return t.assignTier(i.user_id, i.slot, i.duration_days ?? null, actorId, i.mode ?? "scheduled", String((i as any).reason ?? ""));
      }
      if (i.action === "override" || i.action === "revoke")
        return t.setOverride(i.user_id, i.resource_type, i.resource_id, i.action === "override", user.id, String((i as any).reason ?? ""));
      return unknownManageAction("tiers", i.action);
    }
    case INVITES_ROUTE: {
      const i = body;
      const inv = await invites();
      const actorId = user.id;
      // Authorization before field validation (paid invite = owner).
      if ((i.action === "create" || i.action === "email")
        && i.tier && i.tier !== "standard" && !actor.isOwner)
        throw new Error("Only the community owner can invite with paid access.");
      if (i.action === "revoke" || i.action === "resend")
        requireManageFields(i, i.action, ["id"]);
      else if (i.action === "bulk-revoke") requireManageFields(i, i.action, ["ids"]);
      else if (i.action === "email") requireManageFields(i, i.action, ["email"]);
      else if (i.action !== "list" && i.action !== "create")
        unknownManageAction("invites", i.action);
      if (i.action === "list") return inv.listInvites(i);
      if (i.action === "revoke" && i.id) {
        const out = await inv.revokeInvite(i.id);
        await (await members()).logAdmin(actorId, "invite.revoke", i.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "bulk-revoke" && i.ids?.length) {
        const out = await inv.bulkRevokeInvites(i.ids);
        await (await members()).logAdmin(actorId, "invite.bulk-revoke", `${out.count} invites; ids=${i.ids.slice(0, 100).join(",")}`, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "resend" && i.id) {
        const existing = await inv.getInvite(i.id);
        if (!existing?.email) throw new Error("Only email invites can be resent");
        if (existing.status !== "active") throw new Error("This invite is no longer active");
        const link = url(`${COMMUNITY_PATH}/join?invite=${existing.code}`);
        const brand = await (await emailModule()).communityBrandName();
        const queued = await (await emailModule()).enqueueManageEmail({
          to: existing.email, userId: `invite:${existing.id}`, kind: "invite",
          subject: `You're invited to ${brand}`,
          heading: `You're invited to ${brand}`,
          body: inviteEmailBody({ brand, resent: true,
            inviterName: await actorDisplayName(actorId),
            tier: existing.tier, durationDays: existing.duration_days,
            expiresAt: existing.expires_at }),
          ctaLabel: "Join now", ctaPath: emailPath(link),
          // Resend is intentional: a fresh dedupe key per resend.
          dedupeKey: `invite-resend:${existing.id}:${Date.now()}`,
          origin: emailOrigin(link),
        });
        if (!queued) throw new Error("Invite email could not be queued.");
        await (await members()).logAdmin(actorId, "invite.resend", existing.email, "", String((i as any).reason ?? ""));
        return { ok: true };
      }
      if (i.action === "create" || i.action === "email") {
        const created = await inv.createInvite({
          tier: i.tier ?? "standard",
          email: i.action === "email" ? i.email : undefined,
          max_uses: i.max_uses,
          expires_days: i.expires_days,
          // Explicit access duration; createInvite rejects a paid
          // tier without one (no silent lifetime invites).
          duration_days: i.duration_days,
        });
        if (i.action === "email" && i.email) {
          try {
            const link = url(`${COMMUNITY_PATH}/join?invite=${created.code}`);
            const brand = await (await emailModule()).communityBrandName();
            const queued = await (await emailModule()).enqueueManageEmail({
              to: i.email, userId: `invite:${created.id}`, kind: "invite",
              subject: `You're invited to ${brand}`,
              heading: `You're invited to ${brand}`,
              body: inviteEmailBody({ brand,
                inviterName: await actorDisplayName(actorId),
                tier: created.tier, durationDays: created.duration_days,
                expiresAt: created.expires_at }),
              ctaLabel: "Join now", ctaPath: emailPath(link),
              dedupeKey: `invite:${created.id}`, origin: emailOrigin(link),
            });
            if (!queued) throw new Error("Invite email could not be queued.");
          } catch (e) {
            // No orphan invite when the email never left (audit M5).
            await inv.revokeInvite(created.id);
            throw e;
          }
        }
        await (await members()).logAdmin(actorId, "invite.create", created.id,
          `${created.tier} max_uses=${created.max_uses}`, String((i as any).reason ?? ""));
        return inv.listInvites();
      }
      return unknownManageAction("invites", i.action);
    }
    case CLASSROOM_ROUTE: {
      const i = body;
      const c = await classroom();
      // Authorization before field validation (gate.set = owner).
      if (i.action === "gate.set" && !canSetGate(actor))
        throw new Error("Only the community owner can set access gates.");
      const classroomFields: Record<string, string[]> = {
        "get-course": ["course_id"], "create-course": ["title"],
        "update-course": ["course_id", "title"], "delete-course": ["course_id"],
        "bulk-courses": ["ids", "bulk_action"],
        "duplicate-course": ["course_id"], "duplicate-lesson": ["lesson_id"],
        "gate.set": ["target", "target_id"],
        "move-lesson-module": ["lesson_id"],
        "rename-module": ["module_id", "title"], "delete-module": ["module_id"],
        "reorder": ["target", "target_id"],
        "create-lesson": ["course_id", "title"], "delete-lesson": ["lesson_id"],
        "create-module": ["course_id", "title"],
        "list-modules": ["course_id"], "list-lessons": ["course_id"],
        "get-lesson": ["lesson_id"],
        "update-lesson": ["lesson_id", "title"],
      };
      if (i.action in classroomFields) {
        requireManageFields(i, i.action, classroomFields[i.action]);
        if (i.action === "reorder" && !i.direction && i.before_id === undefined)
          requireManageFields(i, i.action, ["direction"]);
      } else if (i.action !== "list-admin" && i.action !== "resource-search")
        unknownManageAction("classroom", i.action);
      if (i.action === "list-admin") {
        const page = await c.listCoursesAdminPage({ search: i.search, status: i.status, tier: i.tier, topic_id: i.topic_id, page: i.page, page_size: i.page_size });
        // Grant picker: the access answer comes from the gate owner
        // on the server (effective tier incl. grace/pending, level,
        // staff, override) — the browser never ranks raw tier.
        if (i.user_id) {
          const t = await tiers();
          const ctx = await t.gateContext(i.user_id);
          const staffRoles = await (await import("./identity"))
            .membershipStaffRoles().catch(() => new Map<string, number>());
          const staff = canRoleNumber(staffRoles.get(i.user_id) ?? 0, "gate.view");
          for (const course of page.courses) {
            course.member_has_access = resolveGate([course], {
              loggedIn: true, activeMember: ctx.activeMember,
              tier: ctx.tier, level: ctx.level, staff,
              override: ctx.overrides.has(`course:${course.id}`),
            }).allowed;
          }
        }
        return page;
      }
      if (i.action === "get-course" && i.course_id) return c.getCourseAdmin(i.course_id);
      if (i.action === "create-course" && i.title) {
        // Gate = value authority: staff create member-gated, owner gates.
        if (i.gate_tier && i.gate_tier !== "member" && i.gate_tier !== "standard" && !canSetGate(actor))
          throw new Error("Only the community owner can set access gates.");
        const out = await c.createCourse({ title: i.title, description: i.description, description_pt: i.description_pt, gate_tier: i.gate_tier, cover_url: i.cover_url, status: i.status, outcome: i.outcome, prerequisite_course_id: i.prerequisite_course_id, bloom: i.bloom, teaser_mode: i.teaser_mode, category_ids: i.category_ids });
        await (await members()).logAdmin(user.id, "course.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "update-course" && i.course_id && i.title) {
        const existing = await c.getCourseAdmin(i.course_id) as { gate_tier?: string | null } | null;
        // Gate absen = autosave konten; jangan anggap "member" lalu
        // memblokir staff di course premium / menimpa gate instant.
        const wantedGate = i.gate_tier === undefined ? null
          : normalizeGateTierAlias(i.gate_tier) ?? "member";
        if (existing && wantedGate !== null
          && wantedGate !== (existing.gate_tier ?? "member") && !canSetGate(actor))
          throw new Error("Only the community owner can set access gates.");
        const out = await c.updateCourse(i.course_id, { title: i.title, description: i.description, description_pt: i.description_pt, cover_url: i.cover_url, status: i.status, outcome: i.outcome, prerequisite_course_id: i.prerequisite_course_id, bloom: i.bloom, teaser_mode: i.teaser_mode, category_ids: i.category_ids });
        await (await members()).logAdmin(user.id, "course.update", i.course_id, i.title, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "delete-course" && i.course_id) {
        const out = await c.deleteCourse(i.course_id);
        await (await members()).logAdmin(user.id, "course.delete", i.course_id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "bulk-courses" && i.ids?.length && i.bulk_action) {
        const out = await c.bulkCourses(i.ids, i.bulk_action);
        await (await members()).logAdmin(user.id, `course.bulk-${i.bulk_action}`, `${out.count} courses; ids=${i.ids.slice(0, 100).join(",")}`, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "duplicate-course" && i.course_id) {
        const out = await c.duplicateCourse(i.course_id);
        await (await members()).logAdmin(user.id, "course.duplicate", i.course_id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "duplicate-lesson" && i.lesson_id) {
        const out = await c.duplicateLesson(i.lesson_id);
        await (await members()).logAdmin(user.id, "lesson.duplicate", i.lesson_id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "gate.set" && i.target && i.target_id) {
        const out = await c.setGate(i.target, i.target_id,
          { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_mode: i.gate_mode },
          i.apply_to_children === true);
        await (await members()).logAdmin(
          user.id, "gate.set",
          `${i.target}:${i.target_id}`, c.gateSetDetail(i.target, out, out.children_updated), String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "resource-search") {
        if (!canViewGates(actor)) throw new Error("Only staff can search resources.");
        return c.searchResources(i.search ?? "");
      }
      if (i.action === "move-lesson-module" && i.lesson_id) {
        const out = await c.moveLessonModule(i.lesson_id, i.module_id ?? null);
        await (await members()).logAdmin(user.id, "lesson.move-module", i.lesson_id, `module:${i.module_id ?? "none"}`, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "rename-module" && i.module_id && i.title) {
        await c.renameModule(i.module_id, i.title);
        await (await members()).logAdmin(user.id, "module.rename", i.module_id, i.title, String((i as any).reason ?? ""));
        return { id: i.module_id };
      }
      if (i.action === "delete-module" && i.module_id) {
        await c.deleteModule(i.module_id);
        await (await members()).logAdmin(user.id, "module.delete", i.module_id, "", String((i as any).reason ?? ""));
        return { id: i.module_id, deleted: true };
      }
      if (i.action === "reorder" && i.target && i.target_id && (i.direction || i.before_id !== undefined)) {
        const out = i.direction
          ? await c.reorder(i.target, i.target_id, i.direction, i.course_id)
          : await c.moveBefore(i.target, i.target_id, i.before_id ?? null, i.course_id);
        await (await members()).logAdmin(user.id, "classroom.reorder",
          `${i.target}:${i.target_id}`, i.direction ?? `before:${i.before_id ?? "end"}`, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "create-lesson" && i.course_id && i.title) {
        const out = await c.createLesson({ course_id: i.course_id, module_id: i.module_id, title: i.title, body: i.body, body_pt: i.body_pt, video_url: i.video_url, bloom: i.bloom, teaser_mode: i.teaser_mode });
        await (await members()).logAdmin(user.id, "lesson.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "delete-lesson" && i.lesson_id) {
        await c.deleteLesson(i.lesson_id);
        await (await members()).logAdmin(user.id, "lesson.delete", i.lesson_id, "", String((i as any).reason ?? ""));
        return { id: i.lesson_id, deleted: true };
      }
      if (i.action === "create-module" && i.course_id && i.title) {
        const out = await c.createModule(i.course_id, i.title);
        await (await members()).logAdmin(user.id, "module.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "get-lesson" && i.lesson_id) return c.getLessonAdmin(i.lesson_id);
      if (i.action === "list-modules" && i.course_id)
        return i.page || i.page_size || i.search
          ? c.listModulesPage(i.course_id, { page: i.page, page_size: i.page_size, search: i.search })
          : c.listModules(i.course_id);
      if (i.action === "list-lessons" && i.course_id)
        return i.page || i.page_size || i.search
          ? c.listLessonsAdminPage(i.course_id, { page: i.page, page_size: i.page_size, search: i.search })
          : c.listLessonsAdmin(i.course_id);
      if (i.action === "update-lesson" && i.lesson_id && i.title) {
        await c.updateLesson(i.lesson_id, { title: i.title, body_pt: i.body_pt, video_url: i.video_url, module_id: i.module_id, bloom: i.bloom, teaser_mode: i.teaser_mode });
        await (await members()).logAdmin(user.id, "lesson.update", i.lesson_id, i.title, String((i as any).reason ?? ""));
        return { id: i.lesson_id };
      }
      return unknownManageAction("classroom", i.action);
    }
    case EVENTS_ROUTE: {
      const i = body;
      const e = await events();
      if (i.action === "create") requireManageFields(i, i.action, ["title"]);
      else if (i.action === "update") requireManageFields(i, i.action, ["id", "title"]);
      else if (i.action === "delete") requireManageFields(i, i.action, ["id"]);
      else if (i.action !== "list" && i.action !== "get") unknownManageAction("events", i.action);
      if (i.action === "list") return e.listEventsAdmin(Number(i.page ?? 1) || 1);
      if (i.action === "get" && i.id) return e.getEventAdmin(i.id);
      const actorId = user.id;
      if (i.action === "create" || i.action === "update") {
        // Staff edit content; changing who can access is owner-only.
        // Gate absen pada update = save konten, gate instant tersimpan
        // tidak disentuh dan tidak dianggap berubah ke "member".
        const gateSent = i.gate_tier !== undefined || i.gate_level !== undefined;
        const gateTier = i.gate_tier ?? "member";
        let gateChanged = gateTier !== "member" || (i.gate_level ?? 0) !== 0;
        if (i.action === "update" && i.id) {
          const cur = await e.getEventAdmin(i.id) as any;
          gateChanged = gateSent && !!cur && (gateTier !== (cur.gate_tier ?? "member") || (i.gate_level ?? 0) !== (cur.gate_level ?? 0));
        }
        if (gateChanged && !canSetGate(actor))
          throw new Error("Only the community owner can set access gates.");
      }
      if (i.action === "create") {
        const out = await e.createEvent(i);
        await (await members()).logAdmin(actorId, "event.create", out.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "update" && i.id) {
        const out = await e.updateEvent(i.id, i);
        await (await members()).logAdmin(actorId, "event.update", i.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "delete" && i.id) {
        const out = await e.deleteEvent(i.id);
        await (await members()).logAdmin(actorId, "event.delete", i.id, "", String((i as any).reason ?? ""));
        return out;
      }
      return unknownManageAction("events", i.action);
    }
    case QUESTS_ROUTE: {
      const i = body;
      const g = await gamification();
      if (i.action === "create") requireManageFields(i, i.action, ["title"]);
      else if (i.action === "update") requireManageFields(i, i.action, ["id", "title"]);
      else if (i.action === "delete") requireManageFields(i, i.action, ["id"]);
      else if (i.action === "review")
        requireManageFields(i, i.action, ["submission_id", "decision"]);
      else if (i.action !== "list" && i.action !== "get") unknownManageAction("quests", i.action);
      // Moderator reviews; only Editor/Owner create/edit/delete.
      if ((i.action === "create" || i.action === "update" || i.action === "delete")
        && !canManageQuests(actor))
        throw new Error("Only editors and the owner can create or edit quests.");
      if (i.action === "get" && i.id) return g.getQuestAdmin(i.id);
      const actorId = user.id;
      if (i.action === "create" || i.action === "update") {
        // Gate absen pada update = save konten/reorder, gate instant
        // tersimpan tidak disentuh dan tidak dianggap berubah.
        const gateSent = i.gate_tier !== undefined || i.gate_level !== undefined;
        const gateTier = i.gate_tier ?? "member";
        let gateChanged = gateTier !== "member" || (i.gate_level ?? 0) !== 0;
        if (i.action === "update" && i.id) {
          const cur = await g.getQuestAdmin(i.id) as any;
          gateChanged = gateSent && !!cur && (gateTier !== (cur.gate_tier ?? "member") || (i.gate_level ?? 0) !== (cur.gate_level ?? 0));
        }
        if (gateChanged && !canSetGate(actor))
          throw new Error("Only the community owner can set access gates.");
      }
      if (i.action === "create") {
        const out = await g.createQuest(i);
        await (await members()).logAdmin(actorId, "quest.create", out.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "update" && i.id) {
        const out = await g.updateQuest(i.id, i);
        await (await members()).logAdmin(actorId, "quest.update", i.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "delete" && i.id) {
        const out = await g.deleteQuest(i.id);
        await (await members()).logAdmin(actorId, "quest.delete", i.id, "", String((i as any).reason ?? ""));
        return out;
      }
      if (i.action === "review" && i.submission_id && i.decision) {
        const out = await g.reviewSubmission(actorId, i.submission_id, i.decision, i.review_note ?? "");
        await (await members()).logAdmin(actorId, `quest.${i.decision}`, i.submission_id, i.review_note ?? "", String((i as any).reason ?? i.review_note ?? ""));
        return out;
      }
      if (i.action === "list") {
        const [questPage, queuePage] = await Promise.all([
          g.listQuestsAdmin(Number(i.page ?? 1) || 1),
          g.listSubmissionsPage("pending", Number(i.queue_page ?? 1) || 1),
        ]);
        return { quests: questPage.quests, total: questPage.total,
          page: questPage.page, pages: questPage.pages,
          submissions: queuePage.submissions, queueTotal: queuePage.total,
          queuePage: queuePage.page, queuePages: queuePage.pages };
      }
      return unknownManageAction("quests", i.action);
    }
    case MEMBERS_ROUTE: {
      const i = body;
      const m = await members();
      const at = await adminTeam();
      const actorId = user.id;
      if (!isModeratorActor(actor)) throw new Error("Team and moderators only.");
      // Authorization before field validation (bulk tier = owner).
      if (i.action === "bulk" && i.bulk_action === "tier" && !actor.isOwner)
        throw new Error("Only the community owner can grant or revoke tiers");
      if (i.action === "detail" || i.action === "transfer-owner")
        requireManageFields(i, i.action, ["user_id"]);
      else if (i.action === "set-role")
        requireManageFields(i, i.action, ["user_id", "role"]);
      else if (i.action === "moderator")
        requireManageFields(i, i.action, ["user_id", "assign"]);
      else if (i.action === "sanction")
        requireManageFields(i, i.action, ["user_id", "sanction_kind"]);
      else if (i.action === "sanction-lift")
        requireManageFields(i, i.action, ["sanction_id"]);
      else if (i.action === "trusted")
        requireManageFields(i, i.action, ["user_id", "trusted"]);
      else if (i.action === "status")
        requireManageFields(i, i.action, ["user_id", "status"]);
      else if (i.action === "bulk") {
        requireManageFields(i, i.action, ["bulk_action"]);
        if (!i.all_filtered) requireManageFields(i, i.action, ["ids"]);
      }
      else if (i.action !== "list" && i.action !== "admin-list"
        && i.action !== "moderators" && i.action !== "export")
        unknownManageAction("members", i.action);
      // Assigned moderators act on names, not emails: PII stays staff+.
      const redact = !isStaffActor(actor);
      if (i.action === "detail" && i.user_id) {
        const d = await m.memberDetail(i.user_id);
        return d && redact ? { ...d, email: "" } : d;
      }
      if (i.action === "set-role" && i.user_id) {
        if (!actor.isOwner)
          throw new Error("Only the community owner can change team roles.");
        return m.setMemberRole(actorId, i.user_id, i.role, i.reason ?? "");
      }
      if (i.action === "moderators") {
        const moderators = await at.listModerators() as Record<string, unknown>[];
        return { moderators: redact ? moderators.map((r) => ({ ...r, email: "" })) : moderators };
      }
      if (i.action === "moderator" && i.user_id)
        return { moderators: await at.setModerator(actor, i.user_id, i.category_id ?? "", i.assign === true, i.reason ?? "") };
      if (i.action === "sanction" && i.user_id && i.sanction_kind)
        return at.issueSanction(actor, i.user_id, i.sanction_kind,
          i.duration_hours ?? null, i.reason ?? "");
      if (i.action === "sanction-lift" && i.sanction_id)
        return at.revokeSanction(actor, i.sanction_id, i.reason ?? "");
      if (i.action === "trusted" && i.user_id) {
        if (!isStaffActor(actor) && !actor.moderatorCategories.includes(""))
          throw new Error("Only staff or a global moderator can change trust.");
        // One trust door (feed.ts setMemberTrust), same as
        // Overview trust-author and bulk trust.
        await (await feed()).setMemberTrust(actorId, i.user_id, i.trusted === true,
          { reason: i.reason ?? "", actorContext: actor });
        return m.memberDetail(i.user_id);
      }
      if (i.action === "status" && i.user_id && i.status)
        return m.setStatus(actorId, i.user_id, i.status,
          { hideContent: i.hide_content, reason: i.reason, banDays: i.ban_days, actorContext: actor });
      if (i.action === "transfer-owner" && i.user_id) {
        // Owner-only: transferOwnership rejects anyone but the
        // current explicit owner (staff role alone is not enough).
        const out = await (await store()).transferOwnership(actorId, i.user_id);
        if (!out.ok) throw new Error(out.error ?? "Transfer failed");
        return out;
      }
      if (i.action === "export") {
        if (!canExportPii(actor))
          throw new Error("Member export contains emails and is owner only.");
        return m.exportMembers(i, actorId, i.reason ?? "");
      }
      if (i.action === "bulk" && i.bulk_action)
        return m.bulkMembers(actorId, { ids: i.ids, allFiltered: i.all_filtered, query: { ...i, search_email: !redact }, action: i.bulk_action, slot: i.slot, durationDays: i.duration_days, mode: i.mode, hideContent: i.hide_content, reason: i.reason, banDays: i.ban_days, actorContext: actor });
      if (i.action === "admin-list") {
        const admins = await at.listAdmins();
        return { admins: redact ? admins.map((r) => ({ ...r, email: "" })) : admins };
      }
      if (i.action !== "list") return unknownManageAction("members", i.action);
      const list = await m.listMembers({ ...i, search_email: !redact });
      return redact ? { ...list, members: list.members.map((r) => ({ ...r, email: "" })) } : list;
    }
    case RESOURCES_ROUTE: {
      const i = body;
      const r = await resources();
      const actorId = user.id;
      if (!canViewGates(actor)) throw new Error("Only staff can view access gates.");
      // Authorization before field validation (gate set = owner).
      if ((i.action === "set" || i.action === "bulk-set") && !canSetGate(actor))
        throw new Error("Only the community owner can set access gates.");
      if (i.action === "set") requireManageFields(i, i.action, ["kind", "id"]);
      else if (i.action === "bulk-set") requireManageFields(i, i.action, ["items"]);
      else if (i.action !== "list") unknownManageAction("resources", i.action);
      const listOpts = { group: i.group, page: i.page, pages: i.pages,
        page_size: i.page_size, q: i.q };
      if (i.action === "set" && i.kind && i.id) {
        await r.setResourceGate(i.kind, i.id,
          { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only }, actorId, String((i as any).reason ?? ""));
        return r.listResources(listOpts);
      }
      if (i.action === "bulk-set" && i.items?.length) {
        const out = await r.bulkSetResourceGate(i.items,
          { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only }, actorId, String((i as any).reason ?? ""));
        return { ...out, ...(await r.listResources(listOpts)) };
      }
      if (i.action === "list") return r.listResources(listOpts);
      return unknownManageAction("resources", i.action);
    }
    case CATEGORIES_ROUTE: {
      const i = body;
      const f = await feed();
      const actorId = user.id;
      const reason = String((i as any).reason ?? "");
      // Authorization before field validation: explicitly setting ANY
      // gate on create — including gate_tier='free' (public) — is
      // owner-only (Kontrak D §9.1). No gate fields = staff create.
      if (i.action === "create" && (i.kind ?? "feed") === "feed"
        && (i.gate_tier || (i.gate_level ?? 0) !== 0 || i.gate_read_only)
        && !canSetGate(actor))
        throw new Error("Only the community owner can set access gates.");
      if (i.action === "create") requireManageFields(i, i.action, ["label"]);
      else if (i.action === "rename") requireManageFields(i, i.action, ["id", "label"]);
      else if (i.action === "reorder") requireManageFields(i, i.action, ["id", "direction"]);
      else if (i.action === "delete") requireManageFields(i, i.action, ["id"]);
      else if (i.action === "slowmode")
        requireManageFields(i, i.action, ["id", "slowmode_seconds"]);
      else if (i.action !== "list") unknownManageAction("categories", i.action);
      // Batch D: every category mutation purges the shared
      // categories+rail parts (one door in shared-cache.ts), so a
      // rename/reorder/delete lands in the feed nav immediately
      // instead of after the 300s TTL.
      const mutated = async <T,>(run: () => Promise<T>): Promise<T> => {
        const out = await run();
        await purgeCategoryCaches().catch(() => {});
        return out;
      };
      if (i.action === "create" && i.label) {
        return mutated(() => f.createCategory(i.label!, { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only, kind: i.kind }, actorId, reason));
      }
      if (i.action === "rename" && i.id && i.label) return mutated(() => f.renameCategory(i.id!, i.label!, actorId, reason));
      if (i.action === "reorder" && i.id && i.direction) return mutated(() => f.reorderCategory(i.id!, i.direction!, actorId, reason));
      if (i.action === "delete" && i.id) return mutated(() => f.deleteCategory(i.id!, actorId, reason));
      if (i.action === "slowmode" && i.id) return mutated(() => f.setCategorySlowmode(i.id!, i.slowmode_seconds ?? 0, actorId, reason));
      if (i.action === "list") return f.listCategories(i.kind ?? "feed");
      return unknownManageAction("categories", i.action);
    }
  }
}

/** Error surface for the site door. The plugin door returned handler
 *  messages to staff (owner-only explanations, duration prompts);
 *  safeErrorMessage alone would collapse those to a generic fallback.
 *  Pass through the allowlisted domain messages + the Manage
 *  authorization/business-rule prefixes; everything else (DB/driver
 *  internals) collapses to a generic 500, same as the feed door. */
const MANAGE_MESSAGE_PREFIXES = [
  "Only ",
  "Staff ",
  "Moderators only",
  "Moderators can",
  "Member export",
  "Your account has no email",
  "Transfer failed",
] as const;

export function manageErrorMessage(e: unknown): { status: number; message: string } {
  const safe = safeErrorMessage(e, "");
  if (safe) return { status: 400, message: safe };
  if (e instanceof Error && MANAGE_MESSAGE_PREFIXES.some((p) => e.message.startsWith(p)))
    return { status: 403, message: e.message };
  return { status: 500, message: "Request failed. Try again shortly." };
}
