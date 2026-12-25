// MCP member read tools (Contract 1): thin handlers over existing domain
// functions. Gates mirror the web pages exactly; sensitive fields are
// filtered in guard.ts. No handler here writes data or auto-joins.
import {
  COMMUNITY_PATH, coursePath, lessonPath, modulePath, postPath,
} from "../constants";
import {
  addToCalendarLinks, directoryRoleLabel, gateForResource, gateLabel, levelForPoints,
  planBenefitLines, resolveEffectiveGate, resolveGate, soldPlanSlots,
  type LevelConfig,
} from "../rules";
import {
  legacyTextToPortable, parsePortableText, portableCharCount, portableToPlain,
  truncatePortable,
} from "../portable";
import { listCategories, listComments, listPosts, getPost } from "../feed";
import {
  getCourse, getCourseAdmin, getLessonBody, getLessonWithCourse,
  listCourses, listCoursesAdminPage, listLessons, listLessonsAdmin,
  listModules, orderedLessons, searchCourses, searchResources,
} from "../classroom";
import { eventForViewer, listEvents } from "../events";
import {
  directoryMember, leaderboard, levelDistribution, listDirectory,
  listQuests, memberLevel,
} from "../gamification";
import { listNotifications, unreadCount } from "../notifications";
import { listReviews } from "../reviews";
import { listOffers, listTiers } from "../tiers";
import { planBenefits } from "../resources";
import { getPrefs } from "../email";
import { checkRateLimit, getEnv } from "../ratelimit";
import { getLevelConfig, viewerMembership } from "../store";
import {
  assertActiveMemberCaller, assertCanReadInside, assertCanReadPublic,
  assertClassroomManagerCaller, assertStaffCaller,
  fail, gateActor, portableOrNull, postAllowed, publicComment, publicCourse, publicEvent, publicEvents,
  publicLesson, publicMember, publicPost, type Caller,
} from "./guard";

/** Directory row for MCP: live_role feeds ONLY the display
 *  role_label; the raw value does not leave through MCP. */
function directoryMemberView<T extends {
  is_owner: number; live_role: number; points: number;
}>(m: T, levelConfig: LevelConfig) {
  const { live_role, ...rest } = m;
  return {
    ...publicMember(rest),
    level: levelForPoints(m.points, levelConfig),
    is_owner: m.is_owner === 1,
    role_label: directoryRoleLabel(m.is_owner, live_role),
  };
}

const pages = (total: number, perPage: number) =>
  Math.max(1, Math.ceil(total / perPage));

/** Pagination phase 3: courses/categories/lessons were unbounded.
 *  One bounded page (default 50, max 100) with exact total/pages/
 *  has_next; page clamps to the real range, never an empty page
 *  past the end. The domain lists arrive in their stable display
 *  order (sort_order, created_at/label), so slicing here cannot
 *  duplicate or skip within a call sequence over unchanged data. */
function pageSlice<T>(items: T[], input: any) {
  const perPage = Math.min(100, Math.max(1,
    Math.floor(input?.page_size ?? input?.per_page ?? 50) || 50));
  const total = items.length;
  const pageCount = pages(total, perPage);
  const page = Math.min(pageCount,
    Math.max(1, Math.floor(input?.page ?? 1) || 1));
  return {
    slice: items.slice((page - 1) * perPage, page * perPage),
    total, page, pages: pageCount, per_page: perPage,
    has_next: page < pageCount,
  };
}

async function visiblePost(c: Caller, idOrSlug: string) {
  assertCanReadInside(c);
  const post = await getPost(idOrSlug);
  if (!post || (post.status !== "published" && !c.staff) || !postAllowed(post, c))
    fail("NOT_FOUND", "Post not found.");
  return post!;
}

export const memberReadHandlers = {
  async get_my_profile(c: Caller, _input: unknown, ctx: any) {
    const [membership, level, prefs] = await Promise.all([
      viewerMembership(c.userId),
      memberLevel(c.userId),
      getPrefs(c.userId),
    ]);
    return {
      ok: true,
      user_id: c.userId,
      display_name: ctx?.user?.name ?? "",
      role: c.role,
      is_staff: c.staff,
      is_member: !!membership,
      membership_status: membership?.status ?? null,
      tier: membership?.tier ?? null,
      joined_at: membership?.joined_at ?? null,
      is_owner: membership?.is_owner === 1,
      points: level.points,
      level: level.level,
      level_title: level.title,
      email_preferences: prefs,
    };
  },

  async get_my_level(c: Caller) {
    return { ok: true, ...(await memberLevel(c.userId)) };
  },

  async list_categories(c: Caller, input: any) {
    assertCanReadPublic(c);
    const { slice, ...meta } = pageSlice(await listCategories(), input);
    return { ok: true, categories: slice, ...meta };
  },

  async list_posts(c: Caller, input: any) {
    assertCanReadPublic(c);
    const page = input.page ?? 1;
    const { posts, total } = await listPosts(
      input.category ?? null, page, 30, input.q ?? null, input.sort ?? "default",
      { userId: c.userId, tier: c.gate.tier, level: c.gate.level,
        activeMember: c.gate.activeMember, staff: c.staff },
      { exactTotal: true },
    );
    return {
      ok: true,
      posts: posts.map(publicPost),
      total,
      page,
      per_page: 30,
      pages: pages(total, 30),
      has_next: page * 30 < total,
    };
  },

  async get_post(c: Caller, input: any) {
    const post = await visiblePost(c, input.slug ?? input.id);
    return { ok: true, post: publicPost(post) };
  },

  async list_comments(c: Caller, input: any) {
    const post = await visiblePost(c, input.post_id);
    const limit = input.limit ?? 50;
    const { comments, total, hasMore, nextCursor } =
      await listComments(post.id, limit, null, post.comment_count, input.cursor ?? null);
    return {
      ok: true,
      post_id: post.id,
      comments: comments.map(publicComment),
      total_threads: total,
      limit,
      has_more: hasMore,
      next_cursor: nextCursor,
    };
  },

  async search_community(c: Caller, input: any) {
    assertCanReadPublic(c);
    const rl = await checkRateLimit(await getEnv(), "search", `user:${c.userId}`);
    if (!rl.success)
      fail("RATE_LIMITED", "Too many searches. Please wait a moment and try again.");
    const q = String(input.q).trim().slice(0, 100);
    const type = input.type ?? "community";
    const page = Math.max(1, input.page ?? 1);
    if (type === "classroom") {
      const { courses, total } = await searchCourses(c.userId, q, page, 20);
      return { ok: true, type, q, page, per_page: 20, total,
        pages: pages(total, 20), has_next: page * 20 < total,
        courses: courses.map((course) => publicCourse(course, c)) };
    }
    if (type === "members") {
      assertActiveMemberCaller(c);
      const result = await listDirectory(q, "members", page, 20);
      return {
        ok: true, type, q, total: result.total, page: result.page,
        pages: result.pages, per_page: 20, has_next: result.hasMore,
        members: result.members.map((m) => publicMember({ ...m })),
      };
    }
    const { posts, total } = await listPosts(null, page, 20, q, "default",
      { userId: c.userId, tier: c.gate.tier, level: c.gate.level,
        activeMember: c.gate.activeMember, staff: c.staff }, { exactTotal: true });
    return { ok: true, type, q, page, per_page: 20, total,
      pages: pages(total, 20), has_next: page * 20 < total,
      posts: posts.map(publicPost) };
  },

  async list_reviews(c: Caller, input: any) {
    assertCanReadPublic(c);
    const result = await listReviews(false, input.sort ?? "top", input.page ?? 1);
    return { ok: true, ...result, per_page: 20, has_next: result.hasMore,
      reviews: result.reviews.map((r) => ({ ...r, body_pt: portableOrNull(r.body_pt) })) };
  },

  async list_courses(c: Caller, input: any) {
    assertCanReadInside(c);
    const { slice, ...meta } = pageSlice(await listCourses(c.userId), input);
    return {
      ok: true,
      courses: slice.map((course) => publicCourse(course, c)),
      ...meta,
    };
  },

  async get_course(c: Caller, input: any) {
    assertCanReadInside(c);
    const course = (await getCourse(input.course_id, c.userId))
      ?? (c.staff ? await getCourseAdmin(input.course_id) : null);
    if (!course) fail("NOT_FOUND", "Course not found.");
    const [modules, lessons] = await Promise.all([
      listModules(course!.id),
      listLessons(course!.id, c.userId),
    ]);
    const moduleById = new Map(modules.map((m) => [m.id, m]));
    const ordered = orderedLessons(modules, lessons);
    const orderIndex = new Map(ordered.map((l, i) => [l.id, i]));
    // Lessons paged (phase 3); prev/next + position still computed
    // over the full reading order, so paging never breaks the chain.
    const { slice, total, page, pages: lessonPages, per_page, has_next } =
      pageSlice(ordered, input);
    return {
      ok: true,
      course: publicCourse(course!, c),
      modules: modules.map((m, i) => ({
        id: m.id, course_id: m.course_id, title: m.title,
        gate_tier: m.gate_tier ?? null, gate_level: m.gate_level ?? 0,
        gate_mode: m.gate_mode ?? "inherit", position: i + 1,
      })),
      lessons: slice.map((lesson) => {
        const i = orderIndex.get(lesson.id) ?? 0;
        return {
          ...publicLesson(course!, moduleById.get(lesson.module_id ?? ""), lesson, c),
          position: i + 1,
          prev_lesson_id: i > 0 ? ordered[i - 1].id : null,
          next_lesson_id: i < ordered.length - 1 ? ordered[i + 1].id : null,
        };
      }),
      lessons_total: total, lessons_page: page,
      lessons_pages: lessonPages, lessons_per_page: per_page,
      lessons_has_next: has_next,
    };
  },

  async get_lesson(c: Caller, input: any) {
    assertCanReadInside(c);
    const found = await getLessonWithCourse(input.lesson_id);
    if (!found || (found.course.status !== "published" && !c.staff))
      fail("NOT_FOUND", "Lesson not found.");
    const { lesson, course, module } = found!;
    const gate = resolveGate(
      [course, module ?? {}, lesson],
      gateActor(
        c,
        c.gate.overrides.has(`course:${course.id}`) ||
          c.gate.overrides.has(`lesson:${lesson.id}`),
      ),
    );
    const body = await getLessonBody(lesson.id);
    const base = {
      id: lesson.id,
      course_id: course.id,
      course_title: course.title,
      module_id: lesson.module_id,
      title: lesson.title,
      bloom: lesson.bloom ?? null,
      gate: gate.gate,
      gate_label: gateLabel(gate.gate),
      allowed: gate.allowed,
    };
    // PT is canonical (D6); plain body is only the pre-backfill fallback.
    let pt = parsePortableText(body?.body_pt);
    if (!pt && body?.body) pt = legacyTextToPortable(body.body);
    if (gate.allowed) {
      return {
        ok: true,
        lesson: {
          ...base,
          body: body?.body ?? "",
          body_pt: pt,
          ...(lesson.video_url ? { video_url: lesson.video_url } : {}),
        },
      };
    }
    // Denied: server-truncated PT preview only (30% of visible chars,
    // embeds stripped); full body and video_url never leave the
    // server (same rule as the course page).
    const previewPt = pt
      ? truncatePortable(pt, Math.max(1, Math.floor(portableCharCount(pt) * 0.3)))
          .filter((b) => b._type !== "image" && b._type !== "youtube" && b._type !== "media")
      : [];
    const deny = gate.denyReason;
    const cta = deny === "login"
      ? { label: "Sign in", path: `${COMMUNITY_PATH}/sign-in` }
      : deny === "join"
        ? { label: "Join community", path: `${COMMUNITY_PATH}/join` }
        : deny === "tier:premium"
        ? { label: "Upgrade to Premium", path: `${COMMUNITY_PATH}/plans` }
        : deny === "tier:vip"
          ? { label: "Upgrade to VIP", path: `${COMMUNITY_PATH}/plans` }
          : deny
            ? { label: `Reach Level ${gate.gate.level}`, path: `${COMMUNITY_PATH}/leaderboard` }
            : null;
    return {
      ok: true,
      lesson: {
        ...base,
        deny_reason: deny,
        cta,
        preview: portableToPlain(previewPt),
        preview_pt: previewPt,
      },
    };
  },

  async list_events(c: Caller, input: any) {
    assertCanReadInside(c);
    const page = Math.max(1, input?.page ?? 1);
    const fetched = await listEvents(c.userId,
      { limit: 101, offset: (page - 1) * 100 });
    const events = fetched.slice(0, 100);
    const visible = await publicEvents(events, c);
    return { ok: true, page, per_page: 100, has_next: fetched.length > 100,
      events: visible.map((e) => eventForViewer(
        e as never, e.allowed)) };
  },

  async get_event(c: Caller, input: any) {
    assertCanReadInside(c);
    const event = (await listEvents(c.userId)).find((e) => e.id === input.event_id);
    if (!event) fail("NOT_FOUND", "Event not found.");
    const visible = await publicEvent(event!, c);
    return { ok: true,
      event: eventForViewer(visible as never, visible.allowed) };
  },

  async get_event_calendar_links(c: Caller, input: any) {
    assertCanReadInside(c);
    const event = (await listEvents(c.userId)).find((e) => e.id === input.event_id);
    if (!event) fail("NOT_FOUND", "Event not found.");
    const raw = await publicEvent(event!, c);
    const visible = eventForViewer(raw as never, raw.allowed);
    // Calendar links embed description/location/join_url: build them
    // from the redacted row so a locked event leaks none of them.
    const links = addToCalendarLinks({
      ...visible,
      join_url: "join_url" in visible ? String(visible.join_url) : "",
    });
    return { ok: true, event_id: event!.id, allowed: raw.allowed, links };
  },

  async list_quests(c: Caller) {
    assertCanReadInside(c);
    const quests = await listQuests(c.userId);
    return {
      ok: true,
      quests: quests.map((q) => ({
        id: q.id,
        title: q.title,
        description: q.description,
        description_pt: portableOrNull(q.description_pt),
        points: q.points,
        gate_tier: q.gate_tier ?? "member",
        gate: gateForResource(q),
        gate_label: gateLabel(gateForResource(q)),
        allowed: resolveEffectiveGate(gateForResource(q),
          gateActor(c, c.gate.overrides.has(`quest:${q.id}`))).allowed,
        created_at: q.created_at,
        submission_count: q.submission_count,
        approved_count: q.approved_count,
        my_status: q.my_status,
        my_note: q.my_note,
        my_submission_id: q.my_submission_id ?? null,
      })),
    };
  },

  async get_leaderboard(c: Caller, input: any) {
    assertCanReadInside(c);
    const minLevel = c.community.leaderboard_min_level ?? 0;
    if (!c.staff && minLevel > 0 && c.gate.level < minLevel)
      fail("FORBIDDEN", `Reach Level ${minLevel} to view the leaderboard.`);
    const period = input.period ?? "30d";
    const limit = Math.min(50, Math.max(1, input.limit ?? 10));
    const [rows, distribution, levelConfig] = await Promise.all([
      leaderboard(period, limit),
      levelDistribution(),
      getLevelConfig(),
    ]);
    return {
      ok: true,
      period,
      limit,
      entries: rows.map((r, i) => ({
        rank: i + 1,
        user_id: r.user_id,
        display_name: r.display_name,
        tier: r.tier,
        points: r.points,
        total_points: r.total_points,
        level: levelForPoints(r.total_points, levelConfig),
        is_owner: r.is_owner === 1,
      })),
      level_distribution: distribution,
    };
  },

  async list_members(c: Caller, input: any) {
    assertCanReadInside(c);
    const type = input.type === "team" || input.type === "admin" ? "team" : "members";
    const [result, levelConfig] = await Promise.all([
      listDirectory(input.q ?? "", type, input.page ?? 1, 50), getLevelConfig()]);
    return {
      ok: true,
      members: result.members.map((m) => directoryMemberView(m, levelConfig)),
      total: result.total,
      page: result.page,
      pages: result.pages,
      per_page: 50,
      has_next: result.hasMore,
    };
  },

  async get_member_profile(c: Caller, input: any) {
    assertCanReadInside(c);
    const [member, levelConfig] = await Promise.all([
      directoryMember(input.user_id), getLevelConfig()]);
    if (!member) fail("NOT_FOUND", "Member not found.");
    return {
      ok: true,
      member: directoryMemberView(member!, levelConfig),
    };
  },

  async list_plans(c: Caller) {
    assertCanReadInside(c);
    const [plans, offers, benefits] = await Promise.all([
      listTiers(), listOffers(true), planBenefits().catch(() => null),
    ]);
    return {
      ok: true,
      plans: plans.map((t) => ({
        ...t,
        // One final benefit list, same as Plans/checkout.
        benefits: planBenefitLines(t.slot, benefits,
          { hidden: t.benefit_hidden, manual: t.benefits, soldSlots: soldPlanSlots(plans, offers) }),
        offers: offers.filter((o) => o.tier === t.slot),
      })),
      viewer_tier: c.activeMember ? c.gate.tier : null,
      viewer_plan_expires_at: c.gate.tier_expires_at,
      viewer_read_only_grace: c.gate.read_only,
      viewer_pending_tier: c.gate.pending_tier,
      viewer_pending_starts_at: c.gate.pending_starts_at,
    };
  },

  async list_notifications(c: Caller, input: any) {
    assertActiveMemberCaller(c);
    const [result, unread] = await Promise.all([
      listNotifications(c.userId, input.page ?? 1),
      unreadCount(c.userId),
    ]);
    return { ok: true, ...result, per_page: 30, unread_count: unread };
  },

  async get_email_preferences(c: Caller) {
    assertActiveMemberCaller(c);
    // Two toggles for everyone; no staff-only keys exist anymore.
    return { ok: true, preferences: await getPrefs(c.userId) };
  },

  async get_share_link(c: Caller, input: any, ctx: any) {
    assertCanReadInside(c);
    const absolute = (path: string) =>
      typeof ctx?.url === "function" ? ctx.url(path) : path;
    if (input.target_type === "community") {
      return {
        ok: true,
        target_type: "community",
        title: c.community.name,
        url: absolute(COMMUNITY_PATH),
        path: COMMUNITY_PATH,
      };
    }
    if (input.target_type === "course"
      || input.target_type === "module"
      || input.target_type === "lesson") {
      const target = input.target_type as "course" | "module" | "lesson";
      const notFound = `${target[0].toUpperCase()}${target.slice(1)} not found.`;
      // Member sees published courses only; staff may share a draft
      // course/module/lesson link. A course the caller may not see
      // is NOT_FOUND with no title leaked, whatever the target.
      const courseId = target === "course"
        ? input.id ?? input.course_id
        : input.course_id;
      // Lesson id alone resolves its course (schema: course_id is
      // required only for module); visibility is checked before
      // any title leaves, same published-or-staff rule.
      if (target === "lesson" && !courseId) {
        const found = await getLessonWithCourse(
          String(input.id ?? input.lesson_id ?? ""));
        if (!found
          || (found!.course.status !== "published" && !c.staff))
          fail("NOT_FOUND", notFound);
        const path = lessonPath(found!.course.id, found!.lesson.id);
        return { ok: true, target_type: "lesson", id: found!.lesson.id,
          title: found!.lesson.title, course_id: found!.course.id,
          course_title: found!.course.title,
          course_status: found!.course.status,
          module_id: found!.lesson.module_id,
          url: absolute(path), path };
      }
      if (!courseId) fail("NOT_FOUND", notFound);
      const course = (await getCourse(String(courseId), c.userId))
        ?? (c.staff ? await getCourseAdmin(String(courseId)) : null);
      if (!course) fail("NOT_FOUND", notFound);
      if (target === "course") {
        const path = coursePath(course!.id);
        return { ok: true, target_type: "course", id: course!.id,
          title: course!.title, course_id: course!.id,
          course_status: course!.status, url: absolute(path), path };
      }
      if (target === "module") {
        const moduleId = String(input.id ?? input.module_id ?? "");
        const mod = (await listModules(course!.id))
          .find((m) => m.id === moduleId);
        if (!mod) fail("NOT_FOUND", notFound);
        const path = modulePath(course!.id, mod!.id);
        return { ok: true, target_type: "module", id: mod!.id,
          title: mod!.title, course_id: course!.id,
          course_title: course!.title, course_status: course!.status,
          url: absolute(path), path };
      }
      const lessonId = String(input.id ?? input.lesson_id ?? "");
      const lesson = (await listLessons(course!.id, c.userId))
        .find((l) => l.id === lessonId);
      if (!lesson) fail("NOT_FOUND", notFound);
      const path = lessonPath(course!.id, lesson!.id);
      return { ok: true, target_type: "lesson", id: lesson!.id,
        title: lesson!.title, course_id: course!.id,
        course_title: course!.title, course_status: course!.status,
        module_id: lesson!.module_id, url: absolute(path), path };
    }
    const post = await visiblePost(c, String(input.id));
    const path = postPath(post.slug ?? post.id);
    return { ok: true, target_type: "post", id: post.id, title: post.title, url: absolute(path), path };
  },
};

export type MemberReadTool = keyof typeof memberReadHandlers;

// ---------- P0-C: classroom admin reads ----------
// Registered with the write tools; handler enforces classroom.manage
// because drafts + lesson bodies/video are classroom-manager-only
// (Editor >=40 / owner); the handler re-checks classroom.manage.
// Identity is only ctx.user (resolveCaller).

/** Admin course shape: gate + status explicit, PT parsed. */
export function adminCourse(course: Awaited<ReturnType<typeof getCourseAdmin>>) {
  const c = course!;
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    description_pt: portableOrNull(c.description_pt),
    cover_url: c.cover_url,
    outcome: c.outcome ?? "",
    prerequisite_course_id: c.prerequisite_course_id ?? null,
    bloom: c.bloom ?? null,
    topics: c.topics ?? [],
    has_preview: Boolean(c.has_preview),
    gate_tier: c.gate_tier ?? "member",
    gate_level: c.gate_level ?? 0,
    gate_mode: c.gate_mode ?? "custom",
    status: c.status,
    sort_order: c.sort_order,
    lesson_count: c.lesson_count,
    completions: c.completions ?? 0,
  };
}

export const staffReadHandlers = {
  async list_courses_admin(c: Caller, input: any) {
    await assertClassroomManagerCaller(c);
    const result = await listCoursesAdminPage({
      search: input.search ?? input.q,
      status: input.status,
      tier: input.tier ?? input.gate_tier,
      topic_id: input.topic_id,
      page: input.page,
      page_size: input.page_size,
    });
    return {
      ok: true,
      courses: result.courses.map((course) => adminCourse(course)),
      total: result.total,
      page: result.page,
      pages: result.pages,
      page_size: result.page_size,
      has_next: result.page < result.pages,
    };
  },

  async get_course_admin(c: Caller, input: any) {
    await assertClassroomManagerCaller(c);
    const course = await getCourseAdmin(input.course_id);
    if (!course) fail("NOT_FOUND", "Course not found.");
    const search = typeof input.search === "string" && input.search.trim()
      ? String(input.search) : undefined;
    // Search narrows only the displayed lesson slice (lessons_total
    // counts matches); the full list still backs reading_order_ids,
    // module lesson_count, and each match's reading-order position.
    // With search the full list is summary-only — bodies ride only
    // on the matched rows.
    const [modules, lessons, matched] = await Promise.all([
      listModules(course!.id),
      listLessonsAdmin(course!.id, { includeBody: !search }),
      search
        ? listLessonsAdmin(course!.id, { includeBody: true, search })
        : Promise.resolve(null),
    ]);
    const ordered = orderedLessons(modules, lessons);
    const shown = matched ? orderedLessons(modules, matched) : ordered;
    // Lessons paged (phase 3): full body_pt per lesson is the
    // payload that must not grow unbounded. reading_order_ids
    // stays complete (ids only) so reorder_lessons still works
    // in one call without paging through bodies.
    const { slice, total, page, pages: lessonPages, per_page, has_next } =
      pageSlice(shown, input);
    const positionOf = new Map(ordered.map((l, i) => [l.id, i + 1]));
    return {
      ok: true,
      course: adminCourse(course),
      modules: modules.map((m, i) => ({
        id: m.id,
        course_id: m.course_id,
        title: m.title,
        gate_tier: m.gate_tier ?? null,
        gate_level: m.gate_level ?? 0,
        gate_mode: m.gate_mode ?? "inherit",
        position: i + 1,
        lesson_count: lessons.filter((l) => l.module_id === m.id).length,
      })),
      reading_order_ids: ordered.map((l) => l.id),
      // Reading order (module groups, then ungrouped). Staff shape:
      // full body_pt + video_url, gate explicit per lesson.
      lessons: slice.map((l) => {
        const pt = portableOrNull(l.body_pt);
        return {
          id: l.id,
          course_id: l.course_id,
          module_id: l.module_id,
          title: l.title,
          bloom: l.bloom ?? null,
          body: pt ? portableToPlain(pt) : "",
          body_pt: pt,
          video_url: l.video_url ?? "",
          gate_tier: l.gate_tier ?? null,
          gate_level: l.gate_level ?? 0,
          gate_mode: l.gate_mode ?? "inherit",
          position: positionOf.get(l.id) ?? 0,
        };
      }),
      lessons_total: total, lessons_page: page,
      lessons_pages: lessonPages, lessons_per_page: per_page,
      lessons_has_next: has_next,
    };
  },

  // Mention/resource picker search (Fase 2): the same domain search
  // the Manage resource picker uses, classroom managers only.
  // Domain hits carry hasMore per row; MCP maps it to one envelope
  // has_more and absolutizes href into url (path keeps the href).
  async search_resources(c: Caller, input: any, ctx: any) {
    await assertClassroomManagerCaller(c);
    const rl = await checkRateLimit(await getEnv(), "search", `user:${c.userId}`);
    if (!rl.success)
      fail("RATE_LIMITED", "Too many searches. Please wait a moment and try again.");
    const search = String(input?.search ?? "").trim().slice(0, 100);
    const limit = Math.min(50, Math.max(1,
      Math.floor(input?.limit ?? 20) || 20));
    const hits = await searchResources(search, { limit });
    const absolute = (path: string) =>
      typeof ctx?.url === "function" ? ctx.url(path) : path;
    return {
      ok: true,
      search,
      limit,
      has_more: hits.some((h) => h.hasMore),
      resources: hits.map(({ hasMore: _hasMore, href, ...hit }) => ({
        ...hit, path: href, url: absolute(href),
      })),
    };
  },

  // Admin category list (Fase 2): through the Manage categories
  // door (kind feed/course/quest), staff only; search filters
  // label/slug here, paging reuses pageSlice like list_categories.
  async list_categories_admin(c: Caller, input: any) {
    assertStaffCaller(c);
    const kind = input?.kind ?? null;
    const { handleManageRoute } = await import("../manage-routes");
    const kinds = kind ? [kind] : ["feed", "course", "quest"];
    const rows = (await Promise.all(kinds.map((k) =>
      handleManageRoute("categories", { action: "list", kind: k },
        { id: c.userId, role: c.role }) as Promise<any[]>))).flat();
    const q = String(input?.search ?? "").trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) => String(r.label ?? "").toLowerCase().includes(q)
          || String(r.slug ?? "").toLowerCase().includes(q))
      : rows;
    const { slice, ...meta } = pageSlice(filtered, input);
    return { ok: true, kind, categories: slice, ...meta };
  },
};

export type StaffReadTool = keyof typeof staffReadHandlers;
