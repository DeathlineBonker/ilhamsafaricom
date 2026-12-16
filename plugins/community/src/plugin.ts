import { definePlugin } from "emdash";
import {
  COMMUNITY_PATH,
  ADMIN_PAGES,
  CATEGORIES_ROUTE,
  CLASSROOM_ROUTE,
  EVENTS_ROUTE,
  INVITES_ROUTE,
  MEMBERS_ROUTE,
  OVERVIEW_ROUTE,
  QUESTS_ROUTE,
  RESOURCES_ROUTE,
  MODERATE_ROUTE,
  MODERATION_ROUTE,
  PLUGIN_ID,
  PLUGIN_VERSION,
  SUMMARY_ROUTE,
  TIERS_ROUTE,
  UPDATE_ROUTE,
} from "./constants";
import {
  categoryInputSchema,
  classroomInputSchema,
  eventInputSchema,
  inviteInputSchema,
  membersInputSchema,
  moderationInputSchema,
  questInputSchema,
  resourceInputSchema,
  summaryInputSchema,
  tierInputSchema,
  updateInputSchema,
  validateCommunityUpdate,
  criticalChanges,
} from "./rules";

import { memberReadRoutes, memberReadTools, writeRoutes, writeTools } from "./mcp/tools";
import { registerCommunityPaymentHandler } from "./payment-adapter";

const store = () => import("./store");
const feed = () => import("./feed");
const tiers = () => import("./tiers");
const invites = () => import("./invites");
const classroom = () => import("./classroom");
const members = () => import("./members");
const events = () => import("./events");
const gamification = () => import("./gamification");
const reviews = () => import("./reviews");
const resources = () => import("./resources");
const adminTeam = () => import("./admin-team");

export function createPlugin() {
  // Fulfillment handler must exist in every isolate that can confirm a
  // payment (admin mark-paid/retry runs through the payment plugin
  // route in an isolate where this plugin is also loaded). Idempotent.
  registerCommunityPaymentHandler();
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ["email:send"],
    admin: { pages: [...ADMIN_PAGES] },
    hooks: {
      // Email outbox drain: Mailketing sends one recipient per call, so
      // broadcasts queue and this cron sends a bounded batch each minute.
      "plugin:activate": async (_event: unknown, ctx: any) => {
        await ctx.cron?.schedule?.("email-outbox-drain", { schedule: "* * * * *" });
      },
      cron: async (event: any, ctx: any) => {
        if (event?.name !== "email-outbox-drain" || !ctx.email) return;
        const { drainOutbox, sweepTierExpiryReminders } = await import("./email");
        // One-plan transitions (pending due / grace ended) materialize
        // here every minute; reads also resolve them lazily/SQL-side.
        await (await import("./tiers")).sweepPlanTransitions().catch(()=>0);
        await sweepTierExpiryReminders().catch(()=>0);
        const { sweepEventReminders } = await import("./email");
        await sweepEventReminders().catch(()=>0);
        await (await import("./email")).sweepOrderAlerts().catch(()=>0);
        await drainOutbox((msg) => ctx.email.send(msg));
      },
    },
    routes: {
      [SUMMARY_ROUTE]: {
        input: summaryInputSchema,
        // Assigned (category) moderators are ordinary members in EmDash;
        // handler enforces moderator/staff so they can reach Manage.
        permission: "content:read",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const st = await store();
          const at = await adminTeam();
          const actor = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
          if (!at.isModeratorActor(actor)) throw new Error("Staff and moderators only.");
          return { ...(await st.getSummary()), viewer_role: actor.role, viewer_id: actor.userId,
            is_owner: actor.isOwner, is_admin: at.isAdminActor(actor),
            is_moderator: at.isModeratorActor(actor),
            moderator_categories: actor.moderatorCategories,
            can_export: at.canExportPii(actor), capabilities: at.capabilitiesFor(actor) };
        },
      },
      [OVERVIEW_ROUTE]: {
        input: summaryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const reason = String(ctx.input?.reason ?? "");
          if (ctx.input?.action === "cleanup-orphans") {
            const out = await (await import("./uploads")).cleanupOrphanUploads(ctx.input?.dry_run === true);
            if (!out.dry_run) await (await members()).logAdmin(actor, "storage.cleanup-orphans", `${out.deleted} files`, `scanned ${out.scanned}`, reason);
            return out;
          }
          return ctx.input?.action === "reviews"
            ? (await reviews()).listReviews(true)
            : ctx.input?.action === "review-status" && ctx.input?.id
              ? (await reviews()).setReviewStatus(ctx.input.id, ctx.input.status === "hidden" ? "hidden" : "visible", actor, reason)
              : ctx.input?.action === "log"
            ? (await store()).adminLogPage(Number(ctx.input?.page ?? 1) || 1, String(ctx.input?.filter ?? ""))
            : (await store()).overviewStats();
        },
      },
      [UPDATE_ROUTE]: {
        input: updateInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const update = validateCommunityUpdate(ctx.input);
          const st = await store();
          const current = (await st.getSummary()).community;
          // Trial is money authority (free paid access): owner-only in
          // the API, matching the disabled UI for non-owners.
          const trialChanged =
            (update.trial_enabled !== undefined && update.trial_enabled !== (current.trial_enabled !== 0)) ||
            (update.trial_tier !== undefined && update.trial_tier !== (current.trial_tier ?? "premium")) ||
            (update.trial_days !== undefined && update.trial_days !== (current.trial_days ?? 7));
          // Stage 4 quota is a plan promise too: owner-only, same door.
          const quotaChanged =
            (update.quota_standard !== undefined && update.quota_standard !== (current.quota_standard ?? 0)) ||
            (update.quota_premium !== undefined && update.quota_premium !== (current.quota_premium ?? 0)) ||
            (update.quota_vip !== undefined && update.quota_vip !== (current.quota_vip ?? 0));
          const referralChanged =
            (update.referral_enabled !== undefined && update.referral_enabled !== (current.referral_enabled !== 0)) ||
            (update.referral_reward_days !== undefined && update.referral_reward_days !== (current.referral_reward_days ?? 30));
          if (trialChanged || quotaChanged || referralChanged) {
            const isOwner = !!ctx.user?.id && String(ctx.user.id) === (await st.currentOwnerId());
            if (!isOwner) throw new Error(trialChanged
              ? "Only the community owner can change the free trial."
              : quotaChanged ? "Only the community owner can change the daily post quota."
              : "Only the community owner can change referral rewards.");
          }
          const critical = criticalChanges(current, update);
          if (!Object.keys(critical).length) return st.updateCommunity(update, String(ctx.user?.id ?? "admin"), String(ctx.input?.reason ?? ""));
          // Visibility/joining: highest role only + emailed confirmation.
          const isOwner = !!ctx.user?.id && String(ctx.user.id) === (await st.currentOwnerId());
          if (!isOwner)
            throw new Error("Only the community owner can change visibility or joining.");
          const email = String(ctx.user?.email ?? "");
          if (!email) throw new Error("Your account has no email for confirmation.");
          if (!ctx.email) throw new Error("Email is not configured yet. Set up Mailketing first.");
          const token = await st.createSettingConfirmation(critical, String(ctx.user?.id ?? email), email);
          const link = ctx.url(`${COMMUNITY_PATH}/confirm-setting?token=${token}`);
          const desc = Object.entries(critical).map(([k, v]) => `${k} -> ${v}`).join(", ");
          await ctx.email.send({
            to: email,
            subject: "Confirm community setting change",
            text: `Confirm this change (${desc}) within 30 minutes: ${link}\nIf you did not request it, ignore this email.`,
            html: `<p>Confirm this change (<strong>${desc}</strong>) within 30 minutes.</p><p><a href="${link}">CONFIRM CHANGE</a></p><p>If you did not request it, ignore this email.</p>`,
          });
          // Non-critical fields save now; critical ones stay until confirmed.
          const saved = await st.updateCommunity({ ...update, visibility: undefined, join_mode: undefined }, String(ctx.user?.id ?? "admin"), String(ctx.input?.reason ?? ""));
          return { ...saved, pending_confirmation: critical };
        },
      },
      // Moderation is Editor-level (comments:moderate): a moderator does not
      // need full plugin management to approve, hide, pin, or trust.
      [MODERATION_ROUTE]: {
        input: summaryInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const at = await adminTeam();
          const actor = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
          if (!at.isModeratorActor(actor)) throw new Error("Moderators only.");
          const f = await feed();
          return ctx.input?.action === "hidden"
            ? f.hiddenContent(Number(ctx.input?.page ?? 1) || 1, actor)
            : f.moderationQueue(Number(ctx.input?.page ?? 1) || 1, actor);
        },
      },
      [MODERATE_ROUTE]: {
        input: moderationInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = moderationInputSchema.parse(ctx.input);
          const f = await feed();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "moderator");
          const at = await adminTeam();
          const actorContext = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
          if (!at.isModeratorActor(actorContext)) throw new Error("Moderators only.");
          if (i.action === "hidden") return f.hiddenContent(i.page ?? 1, actorContext);
          if (i.action === "signal-dismiss" && i.target_id) {
            // Identity evidence is staff/global-moderator territory:
            // category-scoped moderators cannot dismiss evasion signals.
            if (!at.isStaffActor(actorContext) && !actorContext.moderatorCategories.includes(""))
              throw new Error("Only staff can dismiss identity review signals.");
            const out = await (await import("./evasion")).resolveReviewSignal(i.target_id, actor, i.reason ?? "");
            return { ...out, queue: await f.moderationQueue(1, actorContext) };
          }
          if ((i.action === "bulk-approve" || i.action === "bulk-hide") && i.items?.length)
            return f.moderateBulk(i.action === "bulk-approve" ? "approve" : "hide", i.items, actor,
              { reason: i.reason, actorContext });
          if (i.target_type && i.target_id)
            return f.moderate(i.action as never, i.target_type, i.target_id, actor,
              { reason: i.reason, actorContext });
          return { count: 0 };
        },
      },
      [TIERS_ROUTE]: {
        input: tierInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = tierInputSchema.parse(ctx.input);
          const t = await tiers();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const isOwner = !!ctx.user?.id && String(ctx.user.id) === (await (await store()).currentOwnerId());
          if ((i.action === "update" || i.action === "offer-upsert" || i.action === "offer-delete" || i.action === "assign" || i.action === "revoke-tier" || i.action === "override" || i.action === "revoke") && !isOwner)
            throw new Error("Only the community owner can change billing/plans");
          if (i.action === "offer-upsert" && i.slot && i.price_idr !== undefined) {
            // Offer duration is explicit: days or null (lifetime offer).
            if (i.duration_days === undefined)
              throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
            return { tiers: await t.listTiers(), offers: await t.upsertOffer({ id: i.offer_id, tier: i.slot, duration_days: i.duration_days, price_idr: i.price_idr, active: i.active }, actor, String((i as any).reason ?? "")) };
          }
          if (i.action === "offer-delete" && i.offer_id)
            return { tiers: await t.listTiers(), offers: await t.deleteOffer(i.offer_id, actor, String((i as any).reason ?? "")) };
          if (i.action === "revoke-tier" && i.user_id) return t.revokeTier(i.user_id, actor, { reason: String((i as any).reason ?? "") });
          if (i.action === "update" && i.slot)
            return t.updateTier(i.slot, i, actor, String((i as any).reason ?? ""));
          if (i.action === "assign" && i.slot && i.user_id) {
            // No silent lifetime: paid assign requires a chosen duration.
            if (i.slot !== "standard" && i.duration_days === undefined)
              throw new Error("Choose an access duration (30 days, 365 days, or lifetime).");
            return t.assignTier(i.user_id, i.slot, i.duration_days ?? null, actor, i.mode ?? "scheduled", String((i as any).reason ?? ""));
          }
          if ((i.action === "override" || i.action === "revoke") && i.user_id && i.resource_type && i.resource_id)
            return t.setOverride(i.user_id, i.resource_type, i.resource_id, i.action === "override", String(ctx.user?.id ?? ctx.user?.email ?? "admin"), String((i as any).reason ?? ""));
          return { tiers: await t.listTiers(), offers: await t.listOffers() };
        },
      },
      [INVITES_ROUTE]: {
        input: inviteInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = inviteInputSchema.parse(ctx.input);
          const inv = await invites();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          if (i.action === "revoke" && i.id) {
            const out = await inv.revokeInvite(i.id);
            await (await members()).logAdmin(actor, "invite.revoke", i.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "bulk-revoke" && i.ids?.length) {
            const out = await inv.bulkRevokeInvites(i.ids);
            await (await members()).logAdmin(actor, "invite.bulk-revoke", `${out.count} invites; ids=${i.ids.slice(0,100).join(",")}`, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "resend" && i.id) {
            const existing = await inv.getInvite(i.id);
            if (!existing?.email) throw new Error("Only email invites can be resent");
            if (existing.status !== "active") throw new Error("This invite is no longer active");
            if (!ctx.email) throw new Error("Email is not configured yet. Set up Mailketing first.");
            const link = ctx.url(`${COMMUNITY_PATH}/join?invite=${existing.code}`);
            await ctx.email.send({
              to: existing.email,
              subject: "You're invited to Self Dev Quest",
              text: `Join Self Dev Quest: ${link}`,
              html: `<p>You're invited to <strong>Self Dev Quest</strong>.</p><p><a href="${link}">JOIN NOW</a></p>`,
            });
            await (await members()).logAdmin(actor, "invite.resend", existing.email, "", String((i as any).reason ?? ""));
            return { ok: true };
          }
          if (i.action === "create" || i.action === "email") {
            // A paid-tier invite grants paid access for free: same
            // money authority as granting a tier (owner only).
            if (i.tier && i.tier !== "standard") {
              const isOwner = !!ctx.user?.id && String(ctx.user.id) === (await (await store()).currentOwnerId());
              if (!isOwner) throw new Error("Only the community owner can invite with paid access.");
            }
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
                if (!ctx.email) throw new Error("Email is not configured yet. Set up Mailketing first.");
                const link = ctx.url(`${COMMUNITY_PATH}/join?invite=${created.code}`);
                await ctx.email.send({
                  to: i.email,
                  subject: "You're invited to Self Dev Quest",
                  text: `Join Self Dev Quest: ${link}`,
                  html: `<p>You're invited to <strong>Self Dev Quest</strong>.</p><p><a href="${link}">JOIN NOW</a></p>`,
                });
              } catch (e) {
                // No orphan invite when the email never left (audit M5).
                await inv.revokeInvite(created.id);
                throw e;
              }
            }
            await (await members()).logAdmin(actor, "invite.create", created.id,
              `${created.tier} max_uses=${created.max_uses}`, String((i as any).reason ?? ""));
            return inv.listInvites();
          }
          return inv.listInvites(i);
        },
      },
      [CLASSROOM_ROUTE]: {
        input: classroomInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = classroomInputSchema.parse(ctx.input);
          const c = await classroom();
          if (i.action === "list-admin")
            return c.listCoursesAdminPage({ search: i.search, status: i.status, tier: i.tier, page: i.page, page_size: i.page_size });
          if (i.action === "get-course" && i.course_id) return c.getCourseAdmin(i.course_id);
          if (i.action === "create-course" && i.title) {
            // Gate = value authority: staff create Standard, owner gates.
            if ((i.required_tier ?? "standard") !== "standard") {
              const at = await adminTeam();
              if (!at.canSetGate(await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0)))
                throw new Error("Only the community owner can set access gates.");
            }
            const out = await c.createCourse({ title: i.title, description: i.description, description_pt: i.description_pt, required_tier: i.required_tier ?? "standard", cover_url: i.cover_url, status: i.status });
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "course.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "update-course" && i.course_id && i.title) {
            const existing = await c.getCourseAdmin(i.course_id) as { required_tier?: string } | null;
            if (existing && (i.required_tier ?? "standard") !== (existing.required_tier ?? "standard")) {
              const at = await adminTeam();
              if (!at.canSetGate(await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0)))
                throw new Error("Only the community owner can set access gates.");
            }
            const out = await c.updateCourse(i.course_id, { title: i.title, description: i.description, description_pt: i.description_pt, required_tier: i.required_tier ?? "standard", cover_url: i.cover_url, status: i.status });
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "course.update", i.course_id, i.title, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "delete-course" && i.course_id) {
            const out = await c.deleteCourse(i.course_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "course.delete", i.course_id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "bulk-courses" && i.ids?.length && i.bulk_action) {
            const out = await c.bulkCourses(i.ids, i.bulk_action);
            await (await members()).logAdmin(String(ctx.user?.id ?? ctx.user?.email ?? "admin"), `course.bulk-${i.bulk_action}`, `${out.count} courses; ids=${i.ids.slice(0,100).join(",")}`, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "duplicate-course" && i.course_id) {
            const out = await c.duplicateCourse(i.course_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? ctx.user?.email ?? "admin"), "course.duplicate", i.course_id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "duplicate-lesson" && i.lesson_id) {
            const out = await c.duplicateLesson(i.lesson_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? ctx.user?.email ?? "admin"), "lesson.duplicate", i.lesson_id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "gate.set" && i.target && i.target_id) {
            // Owner only (capability truth in admin-team.ts).
            const at = await adminTeam();
            const gateActor = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
            if (!at.canSetGate(gateActor)) throw new Error("Only the community owner can set access gates.");
            const out = await c.setGate(i.target, i.target_id,
              { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_mode: i.gate_mode },
              i.apply_to_children === true);
            await (await members()).logAdmin(
              String(ctx.user?.id ?? ctx.user?.email ?? "admin"), "gate.set",
              `${i.target}:${i.target_id}`, c.gateSetDetail(i.target, out, out.children_updated), String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "resource-search") {
            const at = await adminTeam();
            const actor = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
            if (!at.canViewGates(actor)) throw new Error("Only staff can search resources.");
            return c.searchResources(i.search ?? "");
          }
          if (i.action === "move-lesson-module" && i.lesson_id) {
            const out = await c.moveLessonModule(i.lesson_id, i.module_id ?? null);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "lesson.move-module", i.lesson_id, `module:${i.module_id ?? "none"}`, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "rename-module" && i.module_id && i.title) { await c.renameModule(i.module_id, i.title);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "module.rename", i.module_id, i.title, String((i as any).reason ?? ""));
            return { id: i.module_id }; }
          if (i.action === "delete-module" && i.module_id) { await c.deleteModule(i.module_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "module.delete", i.module_id, "", String((i as any).reason ?? ""));
            return { id: i.module_id, deleted: true }; }
          if (i.action === "reorder" && i.target && i.target_id && (i.direction || i.before_id !== undefined)) {
            const out = i.direction
              ? await c.reorder(i.target, i.target_id, i.direction, i.course_id)
              : await c.moveBefore(i.target, i.target_id, i.before_id ?? null, i.course_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "classroom.reorder",
              `${i.target}:${i.target_id}`, i.direction ?? `before:${i.before_id ?? "end"}`, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "create-lesson" && i.course_id && i.title) {
            const out = await c.createLesson({ course_id: i.course_id, module_id: i.module_id, title: i.title, body: i.body, body_json: i.body_json, video_url: i.video_url });
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "lesson.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "delete-lesson" && i.lesson_id) { await c.deleteLesson(i.lesson_id);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "lesson.delete", i.lesson_id, "", String((i as any).reason ?? ""));
            return { id: i.lesson_id, deleted: true }; }
          if (i.action === "create-module" && i.course_id && i.title) {
            const out = await c.createModule(i.course_id, i.title);
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "module.create", String((out as any)?.id ?? i.title), i.title, String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "list-modules" && i.course_id) return c.listModules(i.course_id);
          if (i.action === "list-lessons" && i.course_id) return c.listLessons(i.course_id, null);
          if (i.action === "update-lesson" && i.lesson_id && i.title) {
            await c.updateLesson(i.lesson_id, { title: i.title, body_json: i.body_json, video_url: i.video_url, module_id: i.module_id });
            await (await members()).logAdmin(String(ctx.user?.id ?? "admin"), "lesson.update", i.lesson_id, i.title, String((i as any).reason ?? ""));
            return { id: i.lesson_id };
          }
          return { ok: false };
        },
      },
      [EVENTS_ROUTE]: {
        input: eventInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = eventInputSchema.parse(ctx.input);
          const e = await events();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          if (i.action === "create" || i.action === "update") {
            // Staff edit content; changing who can access is owner-only.
            const gateTier = i.gate_tier ?? (i.required_tier && i.required_tier !== "standard" ? i.required_tier : "member");
            let gateChanged = gateTier !== "member" || (i.gate_level ?? 0) !== 0;
            if (i.action === "update" && i.id) {
              const cur = (await e.listEventsAdmin()).find((x: any) => x.id === i.id) as any;
              gateChanged = !!cur && (gateTier !== (cur.gate_tier ?? "member") || (i.gate_level ?? 0) !== (cur.gate_level ?? 0));
            }
            if (gateChanged) {
              const at = await adminTeam();
              if (!at.canSetGate(await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0)))
                throw new Error("Only the community owner can set access gates.");
            }
          }
          if (i.action === "create") {
            const out = await e.createEvent(i);
            await (await members()).logAdmin(actor, "event.create", out.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "update" && i.id) {
            const out = await e.updateEvent(i.id, i);
            await (await members()).logAdmin(actor, "event.update", i.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "delete" && i.id) {
            const out = await e.deleteEvent(i.id);
            await (await members()).logAdmin(actor, "event.delete", i.id, "", String((i as any).reason ?? ""));
            return out;
          }
          return e.listEventsAdmin();
        },
      },
      [QUESTS_ROUTE]: {
        input: questInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = questInputSchema.parse(ctx.input);
          const g = await gamification();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          if (i.action === "create" || i.action === "update") {
            const gateTier = i.gate_tier ?? (i.required_tier && i.required_tier !== "standard" ? i.required_tier : "member");
            let gateChanged = gateTier !== "member" || (i.gate_level ?? 0) !== 0;
            if (i.action === "update" && i.id) {
              const cur = (await g.listQuestsAdmin()).find((x: any) => x.id === i.id) as any;
              gateChanged = !!cur && (gateTier !== (cur.gate_tier ?? "member") || (i.gate_level ?? 0) !== (cur.gate_level ?? 0));
            }
            if (gateChanged) {
              const at = await adminTeam();
              if (!at.canSetGate(await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0)))
                throw new Error("Only the community owner can set access gates.");
            }
          }
          if (i.action === "create") {
            const out = await g.createQuest(i);
            await (await members()).logAdmin(actor, "quest.create", out.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "update" && i.id) {
            const out = await g.updateQuest(i.id, i);
            await (await members()).logAdmin(actor, "quest.update", i.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "delete" && i.id) {
            const out = await g.deleteQuest(i.id);
            await (await members()).logAdmin(actor, "quest.delete", i.id, "", String((i as any).reason ?? ""));
            return out;
          }
          if (i.action === "review" && i.submission_id && i.decision) {
            const out = await g.reviewSubmission(actor, i.submission_id, i.decision, i.review_note ?? "");
            await (await members()).logAdmin(actor, `quest.${i.decision}`, i.submission_id, i.review_note ?? "", String((i as any).reason ?? i.review_note ?? ""));
            return out;
          }
          const [quests, submissions] = await Promise.all([
            g.listQuestsAdmin(), g.listSubmissions("pending"),
          ]);
          return { quests, submissions };
        },
      },
      [MEMBERS_ROUTE]: {
        input: membersInputSchema,
        permission: "content:read",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = membersInputSchema.parse(ctx.input);
          const m = await members();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const at = await adminTeam();
          const actorContext = await at.actorContext(actor, ctx.user?.role ?? 0);
          if (!at.isModeratorActor(actorContext)) throw new Error("Staff and moderators only.");
          // Assigned moderators act on names, not emails: PII stays staff+.
          const redact = !at.isStaffActor(actorContext);
          if (i.action === "detail" && i.user_id) {
            const d = await m.memberDetail(i.user_id);
            return d && redact ? { ...d, email: "" } : d;
          }
          if (i.action === "moderators") {
            const moderators = await at.listModerators() as Record<string, unknown>[];
            return { moderators: redact ? moderators.map((r) => ({ ...r, email: "" })) : moderators };
          }
          if (i.action === "moderator" && i.user_id)
            return { moderators: await at.setModerator(actorContext, i.user_id, i.category_id ?? "", i.assign === true, i.reason ?? "") };
          if (i.action === "sanction" && i.user_id && i.sanction_kind)
            return at.issueSanction(actorContext, i.user_id, i.sanction_kind,
              i.duration_hours ?? null, i.reason ?? "");
          if (i.action === "sanction-lift" && i.sanction_id)
            return at.revokeSanction(actorContext, i.sanction_id, i.reason ?? "");
          if (i.action === "trusted" && i.user_id) {
            if (!at.isStaffActor(actorContext) && !actorContext.moderatorCategories.includes(""))
              throw new Error("Only staff or a global moderator can change trust.");
            return m.setTrusted(actor, i.user_id, i.trusted === true, i.reason ?? "");
          }
          if (i.action === "status" && i.user_id && i.status)
            return m.setStatus(actor, i.user_id, i.status,
              { hideContent: i.hide_content, reason: i.reason, banDays: i.ban_days, actorContext });
          if (i.action === "transfer-owner" && i.user_id) {
            // Owner-only: transferOwnership rejects anyone but the
            // current explicit owner (staff role alone is not enough).
            const out = await (await store()).transferOwnership(actor, i.user_id);
            if (!out.ok) throw new Error(out.error ?? "Transfer failed");
            return out;
          }
          if (i.action === "export") {
            if (!at.canExportPii(actorContext))
              throw new Error("Member export contains emails and is owner/admin only.");
            return m.exportMembers(i, actor, i.reason ?? "");
          }
          if (i.action === "bulk" && i.bulk_action === "tier") {
            const isOwner = !!ctx.user?.id && String(ctx.user.id) === (await (await store()).currentOwnerId());
            if (!isOwner) throw new Error("Only the community owner can grant or revoke tiers");
          }
          if (i.action === "bulk" && i.bulk_action)
            return m.bulkMembers(actor, { ids: i.ids, allFiltered: i.all_filtered, query: i, action: i.bulk_action, slot: i.slot, durationDays: i.duration_days, hideContent: i.hide_content, reason: i.reason, banDays: i.ban_days, actorContext });
          const list = await m.listMembers(i);
          return redact ? { ...list, members: list.members.map((r) => ({ ...r, email: "" })) } : list;
        },
      },
      [RESOURCES_ROUTE]: {
        input: resourceInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = resourceInputSchema.parse(ctx.input);
          const r = await resources();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const at = await adminTeam();
          const gateActor = await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0);
          if (!at.canViewGates(gateActor)) throw new Error("Only staff can view access gates.");
          if ((i.action === "set" || i.action === "bulk-set") && !at.canSetGate(gateActor))
            throw new Error("Only the community owner can set access gates.");
          if (i.action === "set" && i.kind && i.id) {
            await r.setResourceGate(i.kind, i.id,
              { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only }, actor, String((i as any).reason ?? ""));
            return r.listResources();
          }
          if (i.action === "bulk-set" && i.items?.length) {
            const out = await r.bulkSetResourceGate(i.items,
              { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only }, actor, String((i as any).reason ?? ""));
            return { ...out, ...(await r.listResources()) };
          }
          return r.listResources();
        },
      },
      [CATEGORIES_ROUTE]: {
        input: categoryInputSchema,
        permission: "plugins:manage",
        request: { body: "json" },
        handler: async (ctx: any) => {
          const i = categoryInputSchema.parse(ctx.input);
          const f = await feed();
          const actor = String(ctx.user?.id ?? ctx.user?.email ?? "admin");
          const reason = String((i as any).reason ?? "");
          if (i.action === "create" && i.label) {
            if ((i.gate_tier && i.gate_tier !== "free") || (i.gate_level ?? 0) !== 0 || i.gate_read_only) {
              const at = await adminTeam();
              if (!at.canSetGate(await at.actorContext(String(ctx.user?.id ?? ""), ctx.user?.role ?? 0)))
                throw new Error("Only the community owner can set access gates.");
            }
            return f.createCategory(i.label, { gate_tier: i.gate_tier, gate_level: i.gate_level, gate_read_only: i.gate_read_only }, actor, reason);
          }
          if (i.action === "rename" && i.id && i.label) return f.renameCategory(i.id, i.label, actor, reason);
          if (i.action === "reorder" && i.id && i.direction) return f.reorderCategory(i.id, i.direction, actor, reason);
          if (i.action === "delete" && i.id) return f.deleteCategory(i.id, actor, reason);
          if (i.action === "slowmode" && i.id) return f.setCategorySlowmode(i.id, i.slowmode_seconds ?? 0, actor, reason);
          return f.listCategories();
        },
      },
      // MCP tools: member read (Contract 1) + Stages 1-3 writes
      // (member/staff/owner-sensitive). One thin private route per
      // tool under mcp/<tool>; see src/mcp/tools.ts. Adding tools
      // requires fresh admin consent + enable in EmDash.
      ...memberReadRoutes(),
      ...writeRoutes(),
    },
    mcp: { tools: { ...memberReadTools(), ...writeTools() } },
  } as never);
}
export default createPlugin;
