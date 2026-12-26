// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertActiveMemberCaller, assertCanReadInside, assertCanReadPublic,
  errorResult, filterEvent, publicCourse, publicLesson, publicMember,
  publicPost, type Caller,
} from "../src/mcp/guard";
import { communityTools, memberReadSchemas } from "../src/mcp/tools";
import {
  adminCourse, adminEvent, adminQuest, adminSubmission,
  memberReadHandlers, staffReadHandlers,
} from "../src/mcp/member-read";
import { redactLockedEvent } from "../src/rules";

const community = (visibility = "public", join_mode = "open") => ({
  id: "sdq", slug: "sdq", name: "Self Dev Quest", description: "",
  visibility, cover_url: "", join_mode, moderation_default: "first_time",
  post_min_level: 0, comment_min_level: 0, leaderboard_min_level: 0, owner_user_id: null,
});

const caller = (over: Partial<Caller> = {}): Caller => ({
  userId: "u1", personId: "u1", door: "community-token",
  role: 10,
  staff: false,
  community: community(),
  status: "active",
  activeMember: true,
  gate: { activeMember: true, tier: "standard", tier_expires_at: null, points: 0, level: 1, overrides: new Set(), read_only: false, pending_tier: null, pending_starts_at: null },
  ...over,
});

const course = {
  id: "c1", title: "Course", description: "", cover_url: "",
  gate_tier: "premium", gate_level: 0,
  gate_mode: "custom", status: "published", sort_order: 0,
  lesson_count: 1, done_count: 0, completions: 0,
};
const lesson = {
  id: "l1", course_id: "c1", module_id: null, title: "Lesson",
  video_url: "https://video.example/secret", bloom: "apply" as const,
  gate_tier: null, gate_level: null, gate_mode: "inherit", done: false,
};
const event = {
  id: "e1", title: "Live", description: "SECRET DESCRIPTION", starts_at: "2026-12-20T00:00:00Z",
  ends_at: "2026-12-20T01:00:00Z", timezone: "Asia/Makassar", location: "SECRET PLACE",
  join_url: "https://meet.example/secret", cover_url: "",
  status: "published",
  going_count: 3, my_rsvp: null,
};

describe("mcp member read declarations", () => {
  test("exactly the 24 member read tools (22 Contract 1 + Fase 10 referral/agents), all non-destructive", () => {
    const tools = communityTools().filter(
      (t) => t.name in memberReadHandlers);
    expect(tools).toHaveLength(24);
    expect(Object.keys(memberReadHandlers)).toHaveLength(24);
    for (const tool of tools) {
      expect(tool.readOnly).toBe(true);
      expect(tool.destructive).toBe(false);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.input).toBe(
        memberReadSchemas[tool.name as keyof typeof memberReadSchemas]);
    }
  });

  test("personal-token door only: no EmDash MCP host registration", () => {
    // Community MCP is personal-token only; the EmDash plugin host
    // must not register community tools or routes again.
    const plugin = readFileSync(
      "plugins/community/src/plugin.ts", "utf8");
    for (const hostFn of ["memberReadTools", "memberReadRoutes",
      "writeTools", "writeRoutes", "writePermissions"])
      expect(plugin, hostFn).not.toContain(hostFn);
    const toolsSrc = readFileSync(
      "plugins/community/src/mcp/tools.ts", "utf8");
    for (const hostFn of ["export function memberReadTools",
      "export function memberReadRoutes", "export function writeTools",
      "export function writeRoutes", "export const writePermissions"])
      expect(toolsSrc, hostFn).not.toContain(hostFn);
    // Fase 10 registry pin: 126 tools total; readOnly = 24 member
    // reads + 15 staff admin reads (privileged: write-scoped
    // token + capability gate, never the read-scoped list).
    const all = communityTools();
    expect(all).toHaveLength(126);
    expect(all.filter((t) => t.readOnly)).toHaveLength(39);
    expect(Object.keys(staffReadHandlers).sort()).toEqual([
      "get_course_admin", "get_email_outbox_status",
      "get_event_admin", "get_overview_stats", "get_quest_admin",
      "list_admin_log", "list_categories_admin",
      "list_courses_admin", "list_events_admin",
      "list_hidden_content", "list_moderation_queue",
      "list_quest_submissions", "list_quests_admin",
      "list_reviews_admin", "search_resources",
    ]);
    expect(all.filter((t) => t.privilegedRead).map((t) => t.name).sort())
      .toEqual(Object.keys(staffReadHandlers).sort());
    expect(all.filter((t) => t.readOnly && !t.privilegedRead)
      .map((t) => t.name).sort())
      .toEqual(Object.keys(memberReadHandlers).sort());
    for (const tool of all.filter((t) => t.privilegedRead)) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.destructive, tool.name).toBe(false);
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
    }
  });

  test("input schemas reject unknown keys and bad pagination", () => {
    expect(memberReadSchemas.list_posts.safeParse({ page: 2 }).success).toBe(true);
    expect(memberReadSchemas.list_posts.safeParse({ page: 0 }).success).toBe(false);
    expect(memberReadSchemas.list_posts.safeParse({ user_id: "spoof" }).success).toBe(false);
    expect(memberReadSchemas.get_post.safeParse({}).success).toBe(false);
    expect(memberReadSchemas.get_post.safeParse({ slug: "hello" }).success).toBe(true);
    expect(memberReadSchemas.list_comments.safeParse({ post_id: "p1", limit: 501 }).success).toBe(false);
    expect(memberReadSchemas.search_community.safeParse({ q: "x".repeat(101) }).success).toBe(false);
    // Pagination phase 1: cursor comments, paged search/events.
    expect(memberReadSchemas.list_comments.safeParse(
      { post_id: "p1", limit: 50, cursor: "abc" }).success).toBe(true);
    expect(memberReadSchemas.search_community.safeParse(
      { q: "x", page: 2 }).success).toBe(true);
    expect(memberReadSchemas.list_events.safeParse({ page: 2 }).success).toBe(true);
    expect(memberReadSchemas.list_events.safeParse({ page: 0 }).success).toBe(false);
    // Fase 5 list_categories kind + search.
    expect(memberReadSchemas.list_categories.safeParse(
      { kind: "quest", search: "dis", page: 1 }).success).toBe(true);
    expect(memberReadSchemas.list_categories.safeParse(
      { kind: "bogus" }).success).toBe(false);
  });

  test("share link schema: module needs id + course_id, lesson id alone", () => {
    const share = memberReadSchemas.get_share_link;
    expect(share.safeParse({ target_type: "community" }).success).toBe(true);
    expect(share.safeParse({ target_type: "post", id: "p1" }).success).toBe(true);
    expect(share.safeParse({ target_type: "course", id: "c1" }).success).toBe(true);
    // course_id alone never substitutes for the course id.
    expect(share.safeParse(
      { target_type: "course", course_id: "c1" }).success).toBe(false);
    expect(share.safeParse(
      { target_type: "module", id: "m1", course_id: "c1" }).success).toBe(true);
    expect(share.safeParse(
      { target_type: "module", id: "m1" }).success).toBe(false);
    expect(share.safeParse(
      { target_type: "module", course_id: "c1" }).success).toBe(false);
    // Lesson resolves its course from the lesson id; course_id is
    // accepted as a narrowing hint, never required.
    expect(share.safeParse({ target_type: "lesson", id: "l1" }).success).toBe(true);
    expect(share.safeParse(
      { target_type: "lesson", id: "l1", course_id: "c1" }).success).toBe(true);
    expect(share.safeParse({ target_type: "lesson" }).success).toBe(false);
    // Strict keys: handler fallbacks (lesson_id/module_id) are not
    // part of the public schema.
    expect(share.safeParse(
      { target_type: "lesson", lesson_id: "l1" }).success).toBe(false);
    expect(share.safeParse(
      { target_type: "module", module_id: "m1", course_id: "c1" }).success)
      .toBe(false);
  });
});

describe("mcp anti-leak filters", () => {
  test("locked lesson never carries video_url for a standard member", () => {
    const out = publicLesson(course, undefined, lesson, caller());
    expect(out.allowed).toBe(false);
    expect(out.deny_reason).toBe("tier:premium");
    expect("video_url" in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain("secret");
    // Bloom is catalog metadata: visible even when locked, like
    // the title; the content fields stay gated.
    expect(out.bloom).toBe("apply");
    expect(publicLesson(course, undefined,
      { ...lesson, bloom: undefined }, caller()).bloom).toBeNull();
  });

  test("premium member and staff do receive video_url", () => {
    const premium = caller({
      gate: { activeMember: true, tier: "premium", tier_expires_at: null, points: 0, level: 1, overrides: new Set(), read_only: false, pending_tier: null, pending_starts_at: null },
    });
    expect(publicLesson(course, undefined, lesson, premium).video_url)
      .toBe("https://video.example/secret");
    const staff = caller({ role: 20, staff: true });
    expect(publicLesson(course, undefined, lesson, staff).video_url)
      .toBe("https://video.example/secret");
  });

  test("locked event never carries join_url; allowed event does", () => {
    const locked = filterEvent(event, false);
    expect(locked.allowed).toBe(false);
    expect("join_url" in locked).toBe(false);
    expect(JSON.stringify(locked)).not.toContain("secret");
    expect(filterEvent(event, true).join_url).toBe("https://meet.example/secret");
  });

  test("locked event redaction removes description and location too", () => {
    const locked = redactLockedEvent(
      filterEvent(event, false) as unknown as Record<string, unknown>, false);
    expect(JSON.stringify(locked)).not.toContain("SECRET");
    expect(JSON.stringify(locked)).not.toContain("secret");
  });

  test("member rows never carry email", () => {
    const out = publicMember({ user_id: "u2", display_name: "Rani", email: "rani@example.com" });
    expect("email" in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain("rani@example.com");
  });

  test("post output is an explicit field pick, no stray fields", () => {
    const out = publicPost({
      id: "p1", slug: "hello", author_id: "u1", author_name: "Ilham",
      category_slug: null, category_label: null, title: "Hi", body: "Body",
      status: "published", pinned: 0, image_url: "", like_count: 1,
      comment_count: 2, created_at: "2026-12-13T00:00:00Z",
      last_comment_at: null, commenter_names: null,
      // @ts-expect-error deliberate stray field must not pass through
      email: "leak@example.com",
    });
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
  });
});

describe("operator Fase 2 taxonomy shape (public + admin)", () => {
  const topics = [{ id: "t1", label: "Fokus", slug: "fokus" }];
  const taxed = {
    ...course,
    outcome: "Bisa fokus 90 menit",
    prerequisite_course_id: "c0",
    bloom: "analyze" as const,
    topics,
    has_preview: 1,
  };

  test("publicCourse carries taxonomy even when the gate denies", () => {
    const out = publicCourse(taxed, caller());
    // Catalog honesty: a locked course still shows what it teaches
    // (outcome/prerequisite/bloom/topics/preview); only lesson
    // content is gated.
    expect(out.allowed).toBe(false);
    expect(out.outcome).toBe("Bisa fokus 90 menit");
    expect(out.prerequisite_course_id).toBe("c0");
    expect(out.bloom).toBe("analyze");
    expect(out.topics).toEqual(topics);
    expect(out.has_preview).toBe(true);
  });

  test("publicCourse taxonomy defaults are explicit, never undefined", () => {
    const out = publicCourse({ ...course, has_preview: 0 }, caller());
    expect(out.outcome).toBe("");
    expect(out.prerequisite_course_id).toBeNull();
    expect(out.bloom).toBeNull();
    expect(out.topics).toEqual([]);
    expect(out.has_preview).toBe(false);
  });

  test("publicCourse is an explicit field pick, no stray fields", () => {
    const out = publicCourse({
      ...taxed,
      // @ts-expect-error deliberate stray field must not pass through
      internal_notes: "leak@example.com",
    }, caller());
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
    expect("status" in out && out.status).toBe("published");
  });

  test("adminCourse mirrors the taxonomy shape incl. drafts", () => {
    const out = adminCourse({
      ...taxed, status: "draft", sort_order: 3,
      gate_level: 0, gate_mode: "custom",
      // deliberate stray field must not pass through
      internal_notes: "leak@example.com",
    } as never);
    expect(out.outcome).toBe("Bisa fokus 90 menit");
    expect(out.prerequisite_course_id).toBe("c0");
    expect(out.bloom).toBe("analyze");
    expect(out.topics).toEqual(topics);
    expect(out.has_preview).toBe(true);
    expect(out.status).toBe("draft");
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
    const bare = adminCourse({
      ...course, has_preview: 0, sort_order: 0,
      gate_level: 0, gate_mode: "custom",
    } as never);
    expect(bare.outcome).toBe("");
    expect(bare.prerequisite_course_id).toBeNull();
    expect(bare.bloom).toBeNull();
    expect(bare.topics).toEqual([]);
    expect(bare.has_preview).toBe(false);
  });

  test("module rows carry gate + position; admin lessons carry bloom", () => {
    const src = readFileSync(
      new URL("../src/mcp/member-read.ts", import.meta.url), "utf8");
    // get_course (member) and get_course_admin (staff) both number
    // modules in reading order with their explicit gate (the third
    // position: i + 1 is the member lesson row).
    expect(src.match(/position: i \+ 1/g)).toHaveLength(3);
    expect(src.includes("gate_mode: m.gate_mode ?? \"inherit\"")).toBe(true);
    // get_lesson + get_course_admin lesson rows expose bloom.
    expect(src.includes("bloom: lesson.bloom ?? null")).toBe(true);
    expect(src.includes("bloom: l.bloom ?? null")).toBe(true);
    // Fase 3: denied lesson teaser comes from the ONE owner, the
    // duplicated local 0.3 cut is dead in MCP and web alike.
    expect(src.includes("lockedLessonPreview(")).toBe(true);
    expect(src).not.toContain("* 0.3");
    const coursePage = readFileSync(new URL(
      "../../../src/pages/community/[slug]/classroom/[course].astro",
      import.meta.url), "utf8");
    expect(coursePage.includes("lockedLessonPreview(")).toBe(true);
    expect(coursePage).not.toContain("* 0.3");
    // Admin lesson search narrows the slice server-side; the full
    // list still backs reading_order_ids.
    expect(src.includes(
      "listLessonsAdmin(course!.id, { includeBody: true, search })")).toBe(true);
    expect(src.includes("reading_order_ids: ordered.map((l) => l.id)")).toBe(true);
    // list_courses_admin forwards the server-side topic filter.
    expect(src.includes("topic_id: input.topic_id")).toBe(true);
  });
});

describe("operator Fase 2 share + staff-read anti-leak", () => {
  const memberReadSrc = () => readFileSync(
    new URL("../src/mcp/member-read.ts", import.meta.url), "utf8");

  test("share module/lesson: draft titles never leak to members", () => {
    const src = memberReadSrc();
    // Lesson-by-id resolves its course, then the same
    // published-or-staff rule as get_lesson decides before any
    // title leaves; refusal is NOT_FOUND, not a redacted title.
    expect(src.includes(
      "found!.course.status !== \"published\" && !c.staff")).toBe(true);
    // Course/module/lesson-with-course: members read the published
    // catalog door only; the admin (draft) door is staff-only.
    expect(src.includes(
      "c.staff ? await getCourseAdmin(String(courseId)) : null")).toBe(true);
    expect(src.includes("modulePath(course!.id, mod!.id)")).toBe(true);
    expect(src.includes("lessonPath(found!.course.id, found!.lesson.id)")).toBe(true);
    expect(src.includes("lessonPath(course!.id, lesson!.id)")).toBe(true);
  });

  test("staff reads keep their handler gates (classroom vs staff)", () => {
    const src = memberReadSrc();
    const search = src.slice(src.indexOf("async search_resources"),
      src.indexOf("async list_categories_admin"));
    // Resource search includes drafts: classroom managers only,
    // rate-limited like community search, envelope has_more, and
    // the domain hit shape carries no body to leak.
    expect(search.includes("await assertClassroomManagerCaller(c)")).toBe(true);
    expect(search).toContain("checkRateLimit");
    expect(search).toContain("has_more: hits.some((h) => h.hasMore)");
    expect(search).not.toContain("body");
    const categories = src.slice(src.indexOf("async list_categories_admin"),
      src.indexOf("async list_events_admin"));
    // Category admin list is the wider staff (gate.view) door,
    // through the Manage categories route, kind-filtered.
    expect(categories).toContain("assertStaffCaller(c)");
    expect(categories).toContain("manageDoor(c, \"categories\"");
    expect(categories).not.toContain("assertClassroomManagerCaller");
  });
});

describe("mcp membership gates", () => {
  test("banned and left members read nothing", () => {
    for (const status of ["banned", "left", "removed"]) {
      const c = caller({ status, activeMember: false });
      expect(() => assertCanReadPublic(c)).toThrow();
      expect(() => assertCanReadInside(c)).toThrow();
      expect(() => assertActiveMemberCaller(c)).toThrow();
    }
  });

  test("private community needs active membership for inside reads", () => {
    const outsider = caller({
      community: community("private"), status: null, activeMember: false,
      gate: { activeMember: false, tier: "standard", tier_expires_at: null, points: 0, level: 1, overrides: new Set(), read_only: false, pending_tier: null, pending_starts_at: null },
    });
    expect(() => assertCanReadInside(outsider)).toThrow();
    expect(() => assertCanReadPublic(outsider)).toThrow();
  });

  test("public open community stays browsable for a logged-in non-member", () => {
    const outsider = caller({
      status: null, activeMember: false,
      gate: { activeMember: false, tier: "standard", tier_expires_at: null, points: 0, level: 1, overrides: new Set(), read_only: false, pending_tier: null, pending_starts_at: null },
    });
    expect(() => assertCanReadPublic(outsider)).not.toThrow();
    expect(() => assertCanReadInside(outsider)).not.toThrow();
    // ...but member-only reads still refuse, and nothing auto-joins.
    expect(() => assertActiveMemberCaller(outsider)).toThrow();
  });

  test("error envelope is stable and hides internals", () => {
    expect(errorResult(new Error("SQLITE_CONSTRAINT: secret table")))
      .toEqual({ ok: false, error: "INTERNAL", message: "Something went wrong. Please try again." });
  });
});

describe("mcp pagination honesty (phase 1)", () => {
  test("descriptions match real page sizes, no lying caps", () => {
    const tools = communityTools();
    const desc = (name: string) =>
      tools.find((t) => t.name === name)?.description ?? "";
    expect(desc("list_events")).toContain("100 per page");
    expect(desc("list_events")).not.toContain("max 200");
    expect(desc("search_community")).toContain("20 results per page");
    expect(desc("list_members")).toContain("has_next");
    expect(desc("list_comments")).toContain("next_cursor");
    // Fase 2 descriptions name the taxonomy + share targets the
    // handlers actually return.
    for (const field of ["outcome", "prerequisite_course_id", "bloom",
      "topics", "has_preview"])
      expect(desc("list_courses"), field).toContain(field);
    expect(desc("get_share_link")).toContain("module (id + course_id)");
    expect(desc("get_share_link")).toContain("lesson");
  });
});

describe("operator Fase 1 admin body honesty", () => {
  test("get_course_admin asks the domain for lesson bodies", () => {
    const src = readFileSync(
      new URL("../src/mcp/member-read.ts", import.meta.url), "utf8");
    // Regression: description promised body_pt while the summary
    // query returned none; includeBody is the domain door.
    expect(src).toContain("includeBody: true");
    expect(src).not.toContain("banner_url");
  });
});

describe("operator Fase 4 admin shapes (event/quest/submission)", () => {
  const pt = JSON.stringify([{
    _type: "block", _key: "k1", style: "normal", markDefs: [],
    children: [{ _type: "span", _key: "s1", text: "Halo", marks: [] }],
  }]);

  test("adminEvent: draft + join_url + gate explicit, PT parsed, no viewer state", () => {
    const out = adminEvent({
      ...event, status: "draft", description_pt: pt,
      gate_tier: "premium", gate_level: 2, capacity: 30,
      internal_notes: "leak@example.com",
    });
    expect(out.status).toBe("draft");
    expect(out.join_url).toBe("https://meet.example/secret");
    expect(out.gate_tier).toBe("premium");
    expect(out.gate_level).toBe(2);
    expect(out.capacity).toBe(30);
    expect(out.description_pt?.[0]).toMatchObject({ _type: "block" });
    expect("my_rsvp" in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
    const bare = adminEvent({ ...event, description_pt: undefined });
    expect(bare.gate_tier).toBe("member");
    expect(bare.gate_level).toBe(0);
    expect(bare.capacity).toBeNull();
    expect(bare.description_pt).toBeNull();
  });

  test("adminQuest: sort/related/bloom/topics/counts, no my_* state", () => {
    const out = adminQuest({
      id: "q1", title: "Quest", description: "Kerjakan",
      description_pt: pt, points: 25, gate_tier: "vip",
      gate_level: 0, status: "draft", sort_order: 7,
      related_course_id: "c1", related_course_title: "Fokus",
      bloom: "apply", topics: [{ id: "t1", label: "Fokus", slug: "fokus" }],
      submission_count: 4, approved_count: 2,
      created_at: "2026-12-20T00:00:00Z",
      my_status: "pending", my_note: "secret-note",
      internal_notes: "leak@example.com",
    });
    expect(out).toMatchObject({
      status: "draft", sort_order: 7, related_course_id: "c1",
      related_course_title: "Fokus", bloom: "apply",
      submission_count: 4, approved_count: 2,
    });
    expect(out.topics).toHaveLength(1);
    expect(out.description_pt?.[0]).toMatchObject({ _type: "block" });
    expect("my_status" in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain("secret-note");
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
    const bare = adminQuest({
      id: "q2", title: "Q", description: "", points: 10,
      status: "published", created_at: "2026-12-20T00:00:00Z",
    });
    expect(bare).toMatchObject({
      gate_tier: "member", gate_level: 0, sort_order: 0,
      related_course_id: null, bloom: null, topics: [],
      submission_count: 0, approved_count: 0,
    });
  });

  test("adminSubmission: body_pt parsed, explicit pick", () => {
    const out = adminSubmission({
      id: "s1", quest_id: "q1", quest_title: "Quest",
      quest_points: 25, user_id: "u2", display_name: "Rani",
      body: "Halo", body_pt: pt, link_url: "https://example.com/x",
      status: "pending", review_note: "",
      created_at: "2026-12-20T00:00:00Z", reviewed_at: null,
      mention_names: {}, email: "leak@example.com",
    });
    expect(out.body_pt?.[0]).toMatchObject({ _type: "block" });
    expect(out.status).toBe("pending");
    expect(JSON.stringify(out)).not.toContain("leak@example.com");
  });

  test("admin read handler gates ride the capability door", () => {
    const src = readFileSync(
      new URL("../src/mcp/member-read.ts", import.meta.url), "utf8");
    const events = src.slice(src.indexOf("async list_events_admin"),
      src.indexOf("async list_quests_admin"));
    expect(events).toContain('"classroom.manage"');
    expect(events).toContain('manageDoor(c, "events"');
    const quests = src.slice(src.indexOf("async list_quests_admin"));
    expect(quests).toContain('"quest.review"');
    expect(quests).toContain('manageDoor(c, "quests"');
    // Pending queue only: the submissions read maps page onto
    // the Manage queue_page, never a status the door cannot do.
    expect(quests).toContain("queue_page: input?.page ?? 1");
    expect(quests).toContain('status: "pending"');
  });
});

describe("Fase 10 connected agents helper", () => {
  test("list/revoke own grants only via fake oauth", async () => {
    // authorize.ts imports the Workers OAuth provider package,
    // which needs cloudflare:workers; stub it — the helper logic
    // under test takes the oauth door as an injected fake.
    mock.module("@cloudflare/workers-oauth-provider", () => ({
      OAuthProvider: class {},
      AuthorizationError: class extends Error {},
      CimdFetchError: class extends Error {},
      getOAuthApi: () => { throw new Error("stub"); },
    }));
    const { listConnectedAgents, revokeConnectedAgent } =
      await import("../src/mcp/authorize");
    const grants = new Map([
      ["g1", { id: "g1", clientId: "claude", scope: ["mcp:read"],
        createdAt: 1767225600, metadata: {} }],
      ["g2", { id: "g2", clientId: "other", scope: ["mcp:write"],
        createdAt: 1767225600, metadata: {} }],
    ]);
    const seen: string[] = [];
    const oauth = {
      listUserGrants: async (userId: string) => {
        seen.push(`list:${userId}`);
        return { items: [...grants.values()] };
      },
      lookupClient: async (clientId: string) =>
        ({ clientName: `Client ${clientId}` }),
      revokeGrant: async (id: string, userId: string) => {
        seen.push(`revoke:${id}:${userId}`);
        grants.delete(id);
      },
    };
    const agents = await listConnectedAgents(
      {} as never, "ba:u1", oauth as never);
    expect(agents.map((a) => a.id).sort()).toEqual(["g1", "g2"]);
    expect(agents[0].created_at).toContain("2026-01-01");
    await revokeConnectedAgent({} as never, "ba:u1", "g1",
      oauth as never);
    expect(grants.has("g1")).toBe(false);
    expect(seen).toEqual(["list:ba:u1", "revoke:g1:ba:u1"]);
    // Human route is a thin consumer of the same helper.
    const route = readFileSync(
      "src/pages/api/community/mcp-tokens.ts", "utf8");
    expect(route).not.toContain("listUserGrants");
    expect(route).not.toContain("revokeGrant");
  });
});
