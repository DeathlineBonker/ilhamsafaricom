// Fase 3A: human profile parity with MCP (one profile owner),
// avatar source marker durability, live bell count door, and menu
// semantics. Behaviour where a door can run in-process; source
// invariants only for Astro/client wiring that needs a browser.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  __resetSchemaReadyForTests, ensureSchema, SCHEMA_VERSION,
  type D1DatabaseLike,
} from "../src/schema";
import {
  getOwnProfile, ProfileInputError, updateOwnProfile,
} from "../src/profile";
import { syncMemberProfile } from "../src/store";

const src = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

function d1(raw: any): D1DatabaseLike {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => raw.query(query).get(...binds) ?? null,
        all: async () => ({ results: raw.query(query).all(...binds) }),
        run: async () => {
          const r = raw.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
        __exec: () => raw.query(query).run(...binds),
      };
      return stmt;
    },
    batch: async (statements: any[]) => {
      const runAll = raw.transaction(() =>
        statements.map((st) => ({ meta: { changes: st.__exec().changes } })));
      return runAll();
    },
  } as D1DatabaseLike;
}

async function freshProfileDb() {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  __resetSchemaReadyForTests();
  return { raw, db };
}

describe("Fase 3A profile door (human = MCP, one owner)", () => {
  test("bio/avatar save, trim, omitted keeps, clear returns to provider", async () => {
    const { db } = await freshProfileDb();
    const saved = await updateOwnProfile("mem1", {
      bio: "  Halo dari web  ",
      avatar_url: "/api/community/media/community/abc-123.png",
    }, db);
    expect(saved).toEqual({
      ok: true, bio: "Halo dari web",
      avatar_url: "/api/community/media/community/abc-123.png",
      avatar_source: "custom",
    });
    // Omitted fields keep current values (MCP parity).
    const bioOnly = await updateOwnProfile("mem1", { bio: "Baru" }, db);
    expect(bioOnly.avatar_url)
      .toBe("/api/community/media/community/abc-123.png");
    expect(bioOnly.avatar_source).toBe("custom");
    // Clear: back to provider, next sync refills the Google photo.
    const cleared = await updateOwnProfile("mem1",
      { bio: null, avatar_url: null }, db);
    expect(cleared).toEqual({
      ok: true, bio: "", avatar_url: "", avatar_source: "provider",
    });
    expect(await getOwnProfile("mem1", db)).toMatchObject({
      bio: "", avatar_url: "", avatar_source: "provider",
    });
  });

  test("validation is the same door: bio cap, https/media only", async () => {
    const { db } = await freshProfileDb();
    await expect(updateOwnProfile("mem1",
      { bio: "x".repeat(281) }, db))
      .rejects.toBeInstanceOf(ProfileInputError);
    await expect(updateOwnProfile("mem1",
      { avatar_url: "javascript:alert(1)" }, db))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(updateOwnProfile("mem1",
      { avatar_url: "http://example.com/a.png" }, db))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    // Uploaded non-image media is not a profile photo.
    await expect(updateOwnProfile("mem1",
      { avatar_url: "/api/community/media/community/abc-123.pdf" }, db))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    const https = await updateOwnProfile("mem1",
      { avatar_url: "https://example.com/a.png" }, db);
    expect(https.avatar_source).toBe("custom");
  });

  test("own only: updating one member never touches another row", async () => {
    const { db } = await freshProfileDb();
    await updateOwnProfile("mem1", { bio: "Satu" }, db);
    await updateOwnProfile("mem2", { bio: "Dua" }, db);
    expect((await getOwnProfile("mem1", db))?.bio).toBe("Satu");
    expect((await getOwnProfile("mem2", db))?.bio).toBe("Dua");
    // The web door takes the session id only; MCP the token id only.
    const feed = src("src/pages/api/community/feed.ts");
    expect(feed).toContain('"update-my-profile"');
    expect(feed).toContain("updateOwnProfile(user.id");
    const write = src("plugins/community/src/mcp/write.ts");
    expect(write).toContain("updateOwnProfile(c.userId");
    expect(write).not.toContain("INSERT INTO community_profiles");
  });

  test("custom avatar is never overwritten by provider sync", async () => {
    // Gate snapshot says custom: sync returns before any write,
    // even when the Google photo differs.
    await syncMemberProfile("sdq", {
      id: "mem1", name: "Mem",
      avatarUrl: "https://example.com/google-new.png",
    }, {
      status: "active", blocked: false,
      snapshot: {
        visibility: "public", join_mode: "open", owner_user_id: null,
        status: "active", ban_kind: null,
        profile_avatar: "/api/community/media/community/abc-123.png",
        profile_avatar_source: "custom", has_profile: 1,
      },
    });
    // And the upsert itself is guarded for the join door.
    const store = src("plugins/community/src/store.ts");
    expect(store).toContain(
      "AND community_profiles.avatar_source <> 'custom'");
    expect(SCHEMA_VERSION).toBe(55);
    const { raw } = await freshProfileDb();
    const cols = raw.query("PRAGMA table_info(community_profiles)").all()
      .map((c: any) => c.name);
    expect(cols).toContain("avatar_source");
  });

  test("profile page: bio shown, edit form, upload + URL + clear", () => {
    const page = src("src/pages/community/[slug]/profile.astro");
    expect(page).toContain("getOwnProfile(user.id)");
    expect(page).toContain("Edit profile");
    expect(page).toContain('maxlength="280"');
    expect(page).toContain("uploadMediaWithRetry");
    expect(page).toContain('"update-my-profile"');
    expect(page).toContain("Remove custom photo");
    // Uploaded photos render through the one Avatar component.
    const avatar = src("src/components/community/Avatar.astro");
    expect(avatar).toContain("MEDIA_PATH_RE");
  });
});

describe("Fase 3A live bell + menu semantics", () => {
  test("bell-count door is honest; poller pauses hidden, keeps badge on failure", () => {
    const shell = src("src/pages/api/community/shell.ts");
    expect(shell).toContain('part === "bell-count"');
    expect(shell).toContain("unreadCountStrict(user.id)");
    const notifications = src("plugins/community/src/notifications.ts");
    const strict = notifications.slice(
      notifications.indexOf("export async function unreadCountStrict"),
      notifications.indexOf("export async function unreadCount("));
    expect(strict).not.toContain("catch");
    const memberApi = src("plugins/community/src/member-api.ts");
    expect(memberApi).toContain("/api/community/shell?part=bell-count");
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain('data-bell-badge hidden={unread === 0}');
    expect(layout).toContain("45_000");
    expect(layout).toContain('document.visibilityState !== "visible"');
    expect(layout).toContain("visibilitychange");
    expect(layout).toContain("saveData");
    expect(layout).toContain("bellCache = null");
    expect(layout).toContain("bellPollCleanup?.()");
    // Failed poll never paints a fake 0.
    expect(layout).toContain("keep the badge already shown");
  });

  test("true menus carry role menu/menuitem; bell + sort are not forced", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain('role="menu" aria-label="Your account"');
    expect(layout).toContain('aria-haspopup="menu" aria-expanded="false" aria-controls="cm-me-menu"');
    expect(layout).not.toContain('role="menu" aria-label="Notifications"');
    const sort = src("src/pages/community/[slug]/index.astro");
    expect(sort).toContain('aria-label="Sort posts"');
    expect(sort).toContain('aria-current={sort === "default" ? "page" : undefined}');
    const course = src(
      "src/pages/community/[slug]/classroom/[course].astro");
    expect(course).toContain('role="menu" aria-label="Course actions"');
    expect(course).toContain('role="menuitem"');
    const calendar = src("src/pages/community/[slug]/calendar.astro");
    expect(calendar).toContain('role="menu" aria-label="Add to calendar"');
    expect(calendar.match(/role="menuitem"/g)?.length)
      .toBeGreaterThanOrEqual(5);
    for (const f of [
      "src/components/community/ShareButton.astro",
      "src/components/community/PostModal.astro",
      "src/components/community/CommentThread.astro",
    ]) {
      const text = src(f);
      expect(text, f).toContain('aria-haspopup="menu"');
      expect(text, f).toContain('role="menu"');
      expect(text, f).toContain('role="menuitem"');
    }
    // Keyboard owner is overlay.ts, one delegation.
    const overlay = src("plugins/community/src/overlay.ts");
    expect(overlay).toContain('"ArrowDown", "ArrowUp", "Home", "End", "Tab"');
  });
});
