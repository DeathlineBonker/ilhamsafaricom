// C1 inconsistency bugs (contract §6 C1): one test per bug where
// feasible — sqlite for gate SQL semantics, pure units for render /
// editor limits / upload cap / cover URL, grep-contracts for the
// client-only surfaces (toast, Escape, confirm) that need a browser.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { postGateSqlClause } from "../src/feed";
import { effectiveTierSql } from "../src/schema";
import { renderBodyHtml } from "../src/portable";
import { charCountState, editorProfile, surfaceMaxChars } from "../src/editor-profiles";
import { validateImageFile, UPLOAD_MAX_BYTES } from "../src/media/upload-client";
import { isSafeUrl } from "../src/rules";
import { createEvent } from "../src/events";
import { RATE_LIMITS } from "../src/ratelimit";

const src = (p: string) => readFileSync(p, "utf8");

describe("C1 gatedMembers effective tier (§3.1)", () => {
  test("email gate reads effectiveTierSql, never the raw tier column", () => {
    const email = src("plugins/community/src/email.ts");
    const gated = email.slice(email.indexOf("async function gatedMembers"));
    expect(gated).toContain('effectiveTierSql("m.community_id", "m.user_id")');
    expect(gated.slice(0, 900)).not.toContain("SELECT user_id, email, tier");
  });
  test("expired premium resolves standard in that SQL", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE community_memberships (
      community_id TEXT, user_id TEXT, tier TEXT, tier_expires_at TEXT,
      pending_tier TEXT, pending_starts_at TEXT, pending_duration_days INTEGER)`);
    db.exec(`INSERT INTO community_memberships VALUES
      ('sdq','expired','premium','2020-01-01T00:00:00Z',NULL,NULL,NULL),
      ('sdq','live','premium',NULL,NULL,NULL,NULL)`);
    const q = (u: string) =>
      db.query(`SELECT ${effectiveTierSql("'sdq'", `'${u}'`)} AS tier`).get() as { tier: string };
    expect(q("expired").tier).toBe("standard");
    expect(q("live").tier).toBe("premium");
  });
});

describe("C1 MCP write rate limit (§3.4)", () => {
  test("member/staff/sensitive gates all pass the burst brake", () => {
    const write = src("plugins/community/src/mcp/write.ts");
    expect(write).toContain("await rateGate(c, kind)");
    expect(write).toContain('await memberGate(c, ctx, "like")');
    // 18 member writes: 7 lama + Fase 10 member parity (10) +
    // upload_asset member parity (1).
    expect(write.match(/await memberGate\(c, ctx\)/g)).toHaveLength(18);
    // 10 generic staff writes (pin/category-create/announcement +
    // 3 Fase 2 category writes + Fase 5 slowmode/review-status/
    // outbox-requeue/orphan-cleanup); Fase 4 event/quest writes
    // moved to capabilityGate (classroom.manage/quest.manage/
    // quest.review, 8 calls) which passes the same burst brake;
    // moderate/bulk/signal (moderation.queue gate) + 19
    // classroom writes; every gate passes the same burst brake.
    expect(write.match(/await staffGate\(c, ctx\)/g)).toHaveLength(10);
    expect(write.match(/await moderationGate\(c, ctx\)/g)).toHaveLength(3);
    expect(write.match(/await capabilityGate\(c, ctx,/g)).toHaveLength(20);
    const capGate = write.slice(write.indexOf("async function capabilityGate"),
      write.indexOf("async function manageCategory"));
    expect(capGate).toContain("await rateGate(c)");
    expect(write.match(/await classroomGate\(c, ctx\)/g)).toHaveLength(19);
    const sensitive = src("plugins/community/src/mcp/sensitive.ts");
    expect(sensitive.match(/await rateGate\(c\)/g)).toHaveLength(2);
    // Same buckets as the web API route.
    expect(RATE_LIMITS.write.limit).toBe(30);
    expect(RATE_LIMITS.like.limit).toBe(60);
  });
});

describe("C1 post gate SQL semantics + override (§3.2)", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE community_posts (id TEXT, author_id TEXT, category_id TEXT,
             gate_tier TEXT, gate_level INTEGER);
           CREATE TABLE community_categories (id TEXT, gate_tier TEXT, gate_level INTEGER);
           CREATE TABLE community_overrides (user_id TEXT, resource_type TEXT, resource_id TEXT);
           INSERT INTO community_categories VALUES
             ('free',NULL,0), ('legacy',NULL,5), ('prem','premium',0);
           INSERT INTO community_posts VALUES
             ('legacy-level','a','free',NULL,5),
             ('legacy-cat','a','legacy',NULL,0),
             ('prem-post','a','free','premium',0),
             ('level-post','a','free','member',5),
             ('cat-prem','a','prem',NULL,0);
           INSERT INTO community_overrides VALUES ('std','post','prem-post');`);
  const visible = (viewer: Parameters<typeof postGateSqlClause>[0]) => {
    const gate = postGateSqlClause(viewer);
    const rows = db.query(
      `SELECT p.id FROM community_posts p
       LEFT JOIN community_categories c ON c.id = p.category_id
       WHERE ${gate.clause} ORDER BY p.id`,
    ).all(...gate.binds) as { id: string }[];
    return rows.map((r) => r.id);
  };
  test("legacy gate_tier NULL + gate_level 5 is open, as in PostModal", () => {
    const ids = visible({ userId: null, activeMember: false });
    expect(ids).toContain("legacy-level");
    expect(ids).toContain("legacy-cat");
    expect(ids).not.toContain("prem-post");
    expect(ids).not.toContain("level-post");
    expect(ids).not.toContain("cat-prem");
  });
  test("override opens a gated post in feed/search for active members only", () => {
    const std = { userId: "std", tier: "standard", level: 1, activeMember: true };
    expect(visible(std)).toContain("prem-post");
    expect(visible(std)).not.toContain("level-post"); // level 1 < 5
    expect(visible({ ...std, activeMember: false })).not.toContain("prem-post");
    expect(visible({ userId: "other", tier: "standard", level: 9, activeMember: true }))
      .toContain("level-post");
  });
  test("listPosts and hydrateSearchPosts share the one clause", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed.match(/postGateSqlClause\(viewer\)/g)).toHaveLength(2);
    expect(feed).not.toContain("MAX(COALESCE(p.gate_level,0)");
  });
});

describe("C1 toast above dialog + Escape layered (§2.4/§2.10)", () => {
  test("member toast uses popover top layer, fallback inside open dialog", () => {
    // Stage 7: one toast implementation (toast.ts) for member + Manage.
    const toast = src("plugins/community/src/toast.ts");
    expect(toast).toContain('toast.setAttribute("popover", "manual")');
    expect(toast).toContain('document.querySelectorAll("dialog[open]")');
    expect(src("plugins/community/src/postcard-actions.ts")).toContain("showToast(fallback)");
  });
  test("Manage window is Radix Dialog/Sheet, confirm stays native (mega M1-M7)", () => {
    // Architecture changed by the approved mega contract: Manage
    // windows are non-modal Radix Dialog/Sheet composed by the one
    // owner admin/window.tsx (modal focus-trapping would steal
    // focus from the native confirm and editor top-layer panels).
    // Confirm stays the ONE native confirm-dialog.ts above them.
    const win = src("plugins/community/src/admin/window.tsx");
    expect(win).toContain("modal={false}");
    expect(win).toContain("onEscapeKeyDown={guardEscape(parked)}");
    // Layer guard: confirm/editor/picker above the window own Escape.
    expect(win).toContain("dialog[open]");
    expect(win).not.toContain("showModal");
    expect(win).not.toContain("useConfirm");
    const confirm = src("plugins/community/src/confirm-dialog.ts");
    expect(confirm).toContain("export function confirmDialog");
    // Manage toast is the shared toast.ts implementation (stage 7):
    // popover top layer, else it hides under an open native dialog.
    const admin = src("plugins/community/src/admin.tsx");
    expect(admin).toContain('import { showToast } from "./toast"');
    expect(admin).not.toContain("toastRef");
    expect(admin).not.toContain("useConfirm");
  });
  test("Escape closes PostModal/share menu only, not the dialog", () => {
    // O1: both menus are declarative overlay popovers (top layer,
    // one Escape order); open/close behaviour in menu-position.test.
    for (const p of ["src/components/community/PostModal.astro",
      "src/components/community/ShareButton.astro"]) {
      const s = src(p);
      expect(s.match(/popover="auto" data-overlay="menu"/g)?.length).toBeGreaterThanOrEqual(1);
      expect(s.match(/popovertarget=/g)?.length).toBeGreaterThanOrEqual(1);
      expect(s).not.toContain("<details");
    }
  });
});

describe("C1 confirm downgrade 3-choice, no alert/native confirm (§2.2)", () => {
  test("choiceDialog: alt is a button, Escape/backdrop are cancel", () => {
    const dlg = src("plugins/community/src/confirm-dialog.ts");
    expect(dlg).toContain('alt?.addEventListener("click", () => done("alt"))');
    // Escape/backdrop = cancel via the one dialog wiring.
    expect(dlg).toContain('openDialog(dlg, { onRequestClose: () => { done("cancel"); return false; } });');
    const plans = src("src/pages/community/[slug]/plans.astro");
    expect(plans).toContain("choiceDialog(");
    expect(plans).toContain('if (choice === "cancel") return;');
    expect(plans).not.toContain('cancelLabel: "Immediate instead"');
  });
  test("no alert()/window.confirm in community surfaces", () => {
    const roots = ["src/pages/community", "src/components/community", "plugins/community/src"];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(astro|ts|tsx)$/.test(name)) {
          const body = src(p);
          if (/(^|[^.\w])alert\(|window\.confirm\(/.test(body)) hits.push(p);
        }
      }
    };
    roots.forEach(walk);
    expect(hits).toEqual([]);
  });
});

describe("C1 mentionNames render callers (§4.2)", () => {
  const pt = JSON.stringify([{ _type: "block", _key: "b1", style: "normal", markDefs: [],
    children: [
      { _type: "span", _key: "s1", text: "hi ", marks: [] },
      { _type: "mention", _key: "m1", id: "u1", label: "Nama Lama", kind: "member" },
    ] }]);
  test("record mentionNames renders live name, null renders plain", () => {
    expect(renderBodyHtml("", pt, { mentionNames: { u1: "Nama Baru" } }))
      .toContain("@Nama Baru");
    const departed = renderBodyHtml("", pt, { mentionNames: { u1: null } });
    expect(departed).toContain("@Nama Lama");
    expect(departed).not.toContain("mention-chip");
  });
  test("every stored-content render caller passes mentionNames", () => {
    const files = [
      "plugins/community/src/admin/OverviewTab.tsx",
      "plugins/community/src/admin/QuestsTab.tsx",
      "src/pages/community/[slug]/index.astro",
      "src/pages/community/[slug]/about.astro",
    ];
    for (const f of files) {
      for (const line of src(f).split("\n"))
        if (/render(Body|Excerpt)Html\(/.test(line) && !line.includes("import"))
          expect(line).toContain("mentionNames");
    }
    // Payloads carry the live names (one helper, member-mentions).
    expect(src("plugins/community/src/feed.ts")).toContain("mentionNamesRecord(items.map");
    expect(src("plugins/community/src/reviews.ts")).toContain("mentionNamesRecord(reviews.map");
    expect(src("plugins/community/src/gamification.ts")).toContain("mentionNamesRecord(subs.map");
  });
});

describe("C1 upload cap message + cover //evil.com (§4.3)", () => {
  test("cap message names the applied cap (member 5 MB, staff 10 MB)", () => {
    const sixMb = { type: "image/png", size: 6 * 1024 * 1024 };
    expect(validateImageFile(sixMb)).toContain("max 5 MB");
    expect(validateImageFile(sixMb, 10 * 1024 * 1024)).toBeNull();
    expect(validateImageFile({ type: "image/png", size: 11 * 1024 * 1024 },
      10 * 1024 * 1024)).toContain("max 10 MB");
    expect(UPLOAD_MAX_BYTES).toBe(5 * 1024 * 1024);
    // Fase 10: cap lives in the storeUpload owner, route thin.
    const owner = src("plugins/community/src/uploads.ts");
    expect(owner).toContain("capBytes");
    expect(owner).not.toContain('"Max 10 MB"');
  });
  test("protocol-relative cover is rejected, site-relative/https pass", async () => {
    expect(isSafeUrl("//evil.com/x.png")).toBe(false);
    expect(isSafeUrl("/api/community/media/community/x.png")).toBe(true);
    expect(isSafeUrl("https://example.com/x.png")).toBe(true);
    await expect(createEvent({
      action: "create", title: "Live", starts_at: "2026-12-20T10:00:00Z",
      ends_at: "2026-12-20T11:00:00Z", cover_url: "//evil.com/x.png",
    } as never)).rejects.toThrow("Cover must be");
  });
});

describe("C1 editor limits per surface (§4.7)", () => {
  const member = editorProfile("member");
  const admin = editorProfile("admin");
  test("counter limit = submit cap, not the 10k profile cap", () => {
    expect(surfaceMaxChars(member, "comment")).toBe(5_000);
    expect(surfaceMaxChars(member, "comment-edit")).toBe(2_000);
    expect(surfaceMaxChars(member, "about")).toBe(1_000);
    expect(surfaceMaxChars(member, "quests")).toBe(5_000);
    expect(surfaceMaxChars(member, "composer")).toBe(10_000);
    expect(surfaceMaxChars(admin, "course-description")).toBe(2_000);
    expect(surfaceMaxChars(admin, "event-description")).toBe(4_000);
    expect(charCountState(8_000, member, "comment").over).toBe(true);
    expect(charCountState(8_000, member, "composer").over).toBe(false);
  });
  test("wysiwyg reads data-surface; surfaces are tagged", () => {
    expect(src("plugins/community/src/wysiwyg.ts"))
      .toContain("charCountState(portableCharCount(pt), profile, root.dataset.surface)");
    expect(src("src/components/community/CommentThread.astro")).toContain('data-surface="comment"');
    expect(src("src/pages/community/[slug]/about.astro")).toContain('data-surface="about"');
    expect(src("src/pages/community/[slug]/quests.astro")).toContain('data-surface="quests"');
    expect(src("plugins/community/src/admin/ClassroomTab.tsx")).toContain('surface="course-description"');
    expect(src("plugins/community/src/admin/EventsTab.tsx")).toContain('surface="event-description"');
    expect(src("plugins/community/src/admin/QuestsTab.tsx")).toContain('surface="quest-description"');
  });
});
