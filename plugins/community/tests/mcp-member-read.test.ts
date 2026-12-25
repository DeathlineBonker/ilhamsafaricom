// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertActiveMemberCaller, assertCanReadInside, assertCanReadPublic,
  errorResult, filterEvent, publicLesson, publicMember, publicPost,
  type Caller,
} from "../src/mcp/guard";
import { communityTools, memberReadSchemas } from "../src/mcp/tools";
import { memberReadHandlers } from "../src/mcp/member-read";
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
  video_url: "https://video.example/secret", gate_tier: null,
  gate_level: null, gate_mode: "inherit", done: 0,
};
const event = {
  id: "e1", title: "Live", description: "SECRET DESCRIPTION", starts_at: "2026-12-20T00:00:00Z",
  ends_at: "2026-12-20T01:00:00Z", timezone: "Asia/Makassar", location: "SECRET PLACE",
  join_url: "https://meet.example/secret", cover_url: "",
  status: "published",
  going_count: 3, my_rsvp: null,
};

describe("mcp member read declarations", () => {
  test("exactly the 22 Contract 1 read tools, all non-destructive", () => {
    const tools = communityTools().filter(
      (t) => t.name in memberReadHandlers);
    expect(tools).toHaveLength(22);
    expect(Object.keys(memberReadHandlers)).toHaveLength(22);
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
    // 22 member reads + 2 classroom-manager admin reads are the
    // read-scoped token's whole list.
    expect(communityTools().filter((t) => t.readOnly)).toHaveLength(24);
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
  });
});

describe("mcp anti-leak filters", () => {
  test("locked lesson never carries video_url for a standard member", () => {
    const out = publicLesson(course, undefined, lesson, caller());
    expect(out.allowed).toBe(false);
    expect(out.deny_reason).toBe("tier:premium");
    expect("video_url" in out).toBe(false);
    expect(JSON.stringify(out)).not.toContain("secret");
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
