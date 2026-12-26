// Media R3 behaviour: one registry table client+server, magic-byte
// per kind, caps/roles, Range parsing, serve headers, orphan scan
// catches new kinds, old uploaders never return.
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import {
  matchesMagicBytes, mediaAccessAllowed, mediaHeaders, parseRange,
  sanitizeDownloadName, uploadAccept, uploadCapBytes, uploadSpecForMime,
} from "../src/media/registry";
import { mediaAccessForKey } from "../src/media/model";
import { validateUploadFile } from "../src/media/upload-client";
import { extractMediaKeys, isOrphan } from "../src/uploads";

const MB = 1024 * 1024;
const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => new TextEncoder().encode(s);

describe("R3 registry table is the one source", () => {
  test("caps and roles per approved recommendation", () => {
    const img = uploadSpecForMime("image/png")!;
    expect(uploadCapBytes(img, false)).toBe(5 * MB);
    expect(uploadCapBytes(img, true)).toBe(10 * MB);
    const vid = uploadSpecForMime("video/mp4")!;
    expect(uploadCapBytes(vid, false)).toBeNull(); // member = embed
    expect(uploadCapBytes(vid, true)).toBe(200 * MB);
    expect(uploadCapBytes(uploadSpecForMime("audio/mpeg")!, false)).toBe(25 * MB);
    expect(uploadCapBytes(uploadSpecForMime("application/pdf")!, false)).toBe(25 * MB);
    expect(uploadCapBytes(uploadSpecForMime("application/pdf")!, true)).toBe(50 * MB);
    // Media contract 2026-12-22: SVG upload rejected outright
    // (accepted-then-broken before); no spec exists for it.
    expect(uploadSpecForMime("image/svg+xml")).toBeNull();
    // Phase E office/ZIP: staff-only 50 MB, member refused.
    for (const mime of ["application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/zip"]) {
      const spec = uploadSpecForMime(mime)!;
      expect(spec.kind).toBe("file");
      expect(uploadCapBytes(spec, false)).toBeNull();
      expect(uploadCapBytes(spec, true)).toBe(50 * MB);
    }
    expect(uploadSpecForMime("video/quicktime")).toBeNull();
  });
  test("accept strings derive from the table", () => {
    expect(uploadAccept(["image"])).toBe("image/png,image/jpeg,image/webp,image/gif");
    expect(uploadAccept(["audio", "file"])).toContain("application/pdf");
    expect(uploadAccept(["video"])).toBe("");
    expect(uploadAccept(["video"], true)).toBe("video/mp4,video/webm");
  });
  test("client validation speaks human, same caps as server", () => {
    expect(validateUploadFile({ type: "video/mp4", size: MB }, { kinds: ["video"] }))
      .toContain("staff-only");
    expect(validateUploadFile({ type: "audio/mpeg", size: 26 * MB }, { kinds: ["audio"] }))
      .toContain("max 25 MB");
    expect(validateUploadFile({ type: "application/pdf", size: MB }, { kinds: ["file"] }))
      .toBeNull();
    expect(validateUploadFile({ type: "application/zip", size: MB }, { kinds: ["file"] }))
      .toContain("staff-only");
    expect(validateUploadFile(
      { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", size: MB },
      { kinds: ["file"], isStaff: true })).toBeNull();
    expect(validateUploadFile({ type: "application/x-msdownload", size: MB }, { kinds: ["file"] }))
      .toContain("PDF");
  });
});

describe("R3 magic-byte per kind", () => {
  test("real signatures pass, fakes fail", () => {
    expect(matchesMagicBytes(bytes(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70), "video/mp4")).toBe(true);
    expect(matchesMagicBytes(ascii("<html>evil"), "video/mp4")).toBe(false);
    expect(matchesMagicBytes(bytes(0x1a, 0x45, 0xdf, 0xa3), "video/webm")).toBe(true);
    expect(matchesMagicBytes(ascii("ID3\x03\x00"), "audio/mpeg")).toBe(true);
    expect(matchesMagicBytes(bytes(0xff, 0xfb, 0x90), "audio/mpeg")).toBe(true);
    expect(matchesMagicBytes(ascii("OggS\x00"), "audio/ogg")).toBe(true);
    expect(matchesMagicBytes(bytes(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70), "audio/mp4")).toBe(true);
    expect(matchesMagicBytes(ascii("%PDF-1.7"), "application/pdf")).toBe(true);
    expect(matchesMagicBytes(ascii("%PDF-1.7"), "image/png")).toBe(false);
    expect(matchesMagicBytes(ascii("MZ\x90\x00"), "application/pdf")).toBe(false);
    // ZIP container + OLE compound signatures; fakes rejected.
    const zipHead = bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00);
    expect(matchesMagicBytes(zipHead,
      "application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe(true);
    expect(matchesMagicBytes(zipHead, "application/zip")).toBe(true);
    expect(matchesMagicBytes(ascii("<html>evil"), "application/zip")).toBe(false);
    const oleHead = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    expect(matchesMagicBytes(oleHead, "application/vnd.ms-powerpoint")).toBe(true);
    expect(matchesMagicBytes(oleHead, "application/msword")).toBe(true);
    expect(matchesMagicBytes(zipHead, "application/vnd.ms-powerpoint")).toBe(false);
  });
});

describe("R3 serve Range + headers", () => {
  test("range forms: bounded, open, suffix, invalid", () => {
    expect(parseRange(null, 1000)).toBeNull();
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=500-", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange("bytes=-200", 1000)).toEqual({ start: 800, end: 999 });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=900-5000", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=1000-", 1000)).toBe("invalid");
    expect(parseRange("bytes=500-400", 1000)).toBe("invalid");
    expect(parseRange("bytes=-0", 1000)).toBe("invalid");
    expect(parseRange("items=0-9", 1000)).toBe("invalid");
    expect(parseRange("bytes=0-1,5-6", 1000)).toBe("invalid");
  });
  test("public immutable, private never shared, sandbox kept", () => {
    const pub = mediaHeaders("video/mp4", false);
    expect(pub["Cache-Control"]).toBe("public, max-age=31536000, immutable");
    expect(pub["Accept-Ranges"]).toBe("bytes");
    expect(pub["Content-Security-Policy"]).toBe("sandbox");
    expect(mediaHeaders("video/mp4", true)["Cache-Control"]).toBe("private, max-age=300");
    expect(mediaHeaders("application/pdf", false, 'attachment; filename="a.pdf"')
      ["Content-Disposition"]).toContain("a.pdf");
    expect(mediaAccessAllowed("private", "left", 10)).toBe(false);
    expect(mediaAccessAllowed("private", "active", 10)).toBe(true);
  });
  test("download names cannot escape the header", () => {
    expect(sanitizeDownloadName('a/b"c.pdf')).toBe("a_b_c.pdf");
    expect(sanitizeDownloadName("")).toBe("download");
  });
});

describe("R3 orphan scan catches new kinds", () => {
  test("media block + poster references extracted", () => {
    const pt = JSON.stringify([
      { _type: "media", kind: "video", src: "/api/community/media/community/v1.mp4",
        poster: "/api/community/media/community/p1.jpg" },
      { _type: "media", kind: "file", src: "/api/community/media/community/f1.pdf" },
    ]);
    const keys = extractMediaKeys(pt);
    expect(keys).toContain("community/v1.mp4");
    expect(keys).toContain("community/p1.jpg");
    expect(keys).toContain("community/f1.pdf");
    const old = new Date(Date.now() - 30 * 86400000);
    expect(isOrphan("community/v1.mp4", new Set(keys), old)).toBe(false);
    expect(isOrphan("community/orphan.mp4", new Set(keys), old)).toBe(true);
  });
});

describe("deleted duplicate systems stay dead", () => {
  test("files gone, no import of them anywhere", () => {
    const src = (p: string) => new URL(p, import.meta.url);
    expect(existsSync(src("../src/editor-upload.ts"))).toBe(false);
    expect(existsSync(src("../src/admin/upload.ts"))).toBe(false);
    expect(existsSync(src("../src/editor.ts"))).toBe(false);
    expect(existsSync(src("../src/instrument.ts"))).toBe(false);
    const route = readFileSync(src("../../../src/pages/api/community/upload.ts"), "utf8");
    // Fase 10: spec/disposition live in the storeUpload owner;
    // the human route is a thin consumer streaming the file.
    const owner = readFileSync(src("../src/uploads.ts"), "utf8");
    expect(owner).not.toContain("editor-upload");
    expect(route).not.toContain("uploadSpecForMime");
    expect(route).not.toContain("matchesMagicBytes");
    expect(route).not.toContain("matches the server caps");
    const serve = readFileSync(
      src("../../../src/pages/api/community/media/[...key].ts"), "utf8");
    expect(serve).toContain("parseRange");
    // Gate is checked before serve() processes any range.
    expect(serve.indexOf("mediaAccessAllowed")).toBeLessThan(serve.lastIndexOf("return serve("));
  });
});

describe("deletion wave 2 dead code stays dead", () => {
  test("dead exports and staff_role mirror do not return", () => {
    const dead = ["parsePortableJsonForProfile","PortableMediaBlock","unregisterApprovalExecutor",
      "memberPoints","outboxStats","overrideIds","SHORTCUTS","wysiwygOf","OPERATIONAL_SETTING_FIELDS",
      "openReportCount","ReportReason","GateSetResponse","EffectiveEntitlement","OFFER_DURATIONS",
      "EMBED_PROVIDERS","isMediaLike","UPLOAD_ACCEPT","isLegacyProofKey","canCancelPaymentOrder",
      "questWithdrawAllowed","confirmationUsable","truncateTextPreview","truncateTiptapPreview",
      "isDirectoryAdmin","canChangeCriticalSettings","postJsonLd","movedOrder","mediaKey",
      "sanctionActive","uploadImageWithRetry","UPLOAD_MAX_STAFF_BYTES","escapeDepth","staff_role"];
    const roots = ["../src", "../../payment/src", "../../../src"];
    const walk = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(new URL(e.name + "/", dir))
        : /\.(ts|tsx|astro)$/.test(e.name) ? [readFileSync(new URL(e.name, dir), "utf8")] : []);
    const all = roots.flatMap((r) => walk(new URL(r + "/", import.meta.url))).join("\n");
    for (const name of dead) expect(all).not.toMatch(new RegExp("\\b" + name + "\\b"));
  });
});

// Batch L (2026-12-23): unreferenced/draft/deleted media is never
// public and never cached; gated course/event description media
// follows the resource gate; covers and avatars stay teaser/member.
describe("Batch L media leak guard", () => {
  const community = { id: "c1", visibility: "public", logo_url: null, cover_url: null };
  const row = (over: Record<string, unknown>) => ({
    kind: "post", ref_id: "r1", course_id: null, author_id: "author",
    published: 1, g1_tier: null, g1_level: null, g1_mode: null,
    g2_tier: null, g2_level: null, g2_mode: null,
    g3_tier: null, g3_level: null, g3_mode: null,
    cat_tier: null, cat_level: null, ...over,
  });
  const rank = (t: string | null | undefined) =>
    t === "vip" ? 3 : t === "premium" ? 2 : t === "member" || t === "standard" ? 1 : 0;
  const deps = (rows: unknown[], uploader: string | null = null) => ({
    getDb: async () => ({
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => ({
            results: sql.includes("community_uploads")
              ? (uploader ? [{ user_id: uploader }] : []) : rows,
          }),
        }),
      }),
    }),
    gateContext: async (userId: string | null) => ({
      activeMember: !!userId,
      tier: userId === "premium-user" ? "premium" : "standard",
      level: 0, overrides: new Set<string>(),
    }),
    canRoleNumber: (role: number) => role >= 20,
    effectiveGate: (chain: { gate_tier?: string | null; gate_level?: number | null }[]) => ({
      tier: chain[0]?.gate_tier ?? "member", level: chain[0]?.gate_level ?? 0,
    }),
    gateForResource: (r: { gate_tier?: string | null; gate_level?: number | null }) => ({
      tier: r.gate_tier ?? "member", level: r.gate_level ?? 0,
    }),
    postGate: (p: { gate_tier?: string | null; gate_level?: number | null;
      category_gate_tier?: string | null; category_gate_level?: number | null }) => ({
      tier: rank(p.gate_tier) >= rank(p.category_gate_tier)
        ? (p.gate_tier ?? p.category_gate_tier ?? "free")
        : (p.category_gate_tier ?? "free"),
      level: Math.max(p.gate_level ?? 0, p.category_gate_level ?? 0),
    }),
    resolveEffectiveGate: (
      gate: { tier: string; level: number },
      actor: { loggedIn: boolean; activeMember: boolean; tier: string;
        level: number; staff: boolean; override: boolean },
    ) => ({
      allowed: actor.staff || actor.override
        || (rank(gate.tier) === 0 && gate.level === 0)
        || (actor.activeMember && rank(actor.tier) >= rank(gate.tier)
          && actor.level >= gate.level),
    }),
    gateTierRank: rank,
  });
  const decide = (rows: unknown[], viewer: { id: string; role: number } | null,
    uploader: string | null = null) =>
    mediaAccessForKey("community/x.png", community, viewer, deps(rows, uploader) as never);

  test("unreferenced: visitor and other members denied, uploader/staff no-store", async () => {
    expect((await decide([], null, "uploader")).allowed).toBe(false);
    expect((await decide([], { id: "other", role: 10 }, "uploader")).allowed).toBe(false);
    const own = await decide([], { id: "uploader", role: 10 }, "uploader");
    expect(own).toEqual({ accessClass: "unreferenced", allowed: true,
      cachePublic: false, noStore: true });
    expect((await decide([], { id: "staff", role: 40 })).allowed).toBe(true);
    // Legacy file with no upload record: staff only.
    expect((await decide([], { id: "other", role: 10 })).allowed).toBe(false);
  });
  test("draft/deleted-only reference: author/staff only, never cached", async () => {
    const draft = [row({ published: 0 })];
    expect((await decide(draft, null)).allowed).toBe(false);
    expect((await decide(draft, { id: "other", role: 10 })).allowed).toBe(false);
    const own = await decide(draft, { id: "author", role: 10 });
    expect(own.allowed).toBe(true);
    expect(own.cachePublic).toBe(false);
    expect(own.noStore).toBe(true);
  });
  test("gated course/event description follows gate; cover stays teaser", async () => {
    const desc = [row({ kind: "course", course_id: "r1", g1_tier: "premium" })];
    expect((await decide(desc, null)).allowed).toBe(false);
    expect((await decide(desc, { id: "std", role: 10 })).allowed).toBe(false);
    const prem = await decide(desc, { id: "premium-user", role: 10 });
    expect(prem.allowed).toBe(true);
    expect(prem.cachePublic).toBe(false);
    const evDesc = [row({ kind: "event", g1_tier: "premium" })];
    expect((await decide(evDesc, null)).allowed).toBe(false);
    const cover = [row({ kind: "course-cover", course_id: "r1", g1_tier: "premium" })];
    const coverDecision = await decide(cover, null);
    expect(coverDecision.allowed).toBe(true);
    expect(coverDecision.cachePublic).toBe(true);
    expect(coverDecision.noStore).toBe(false);
  });
  test("published free post and avatar stay public; headers cannot upgrade no-store", async () => {
    const free = await decide([row({ g1_tier: "free" })], null);
    expect(free.allowed).toBe(true);
    expect(free.cachePublic).toBe(true);
    const avatar = await decide(
      [row({ kind: "profile", ref_id: "u1", author_id: "u1" })], null);
    expect(avatar.allowed).toBe(true);
    expect(avatar.cachePublic).toBe(true);
    expect(mediaHeaders("image/png", false, null,
      { accessClass: "unreferenced" })["Cache-Control"]).toBe("private, no-store");
    expect(mediaHeaders("image/png", false, null,
      { noStore: true })["Cache-Control"]).toBe("private, no-store");
  });
});

describe("Batch L D1 compound-select guard", () => {
  test("reference scan never sends more than four UNION branches per query", async () => {
    // D1 rejects larger compound SELECTs; the old 9-branch UNION
    // failed live and every non-brand media 404'd fail-closed.
    const sqls: string[] = [];
    const base = {
      getDb: async () => ({
        prepare: (sql: string) => {
          sqls.push(sql);
          return { bind: () => ({ all: async () => ({ results: [] }) }) };
        },
      }),
      gateContext: async () => ({ activeMember: false, tier: "standard",
        level: 0, overrides: new Set<string>() }),
      canRoleNumber: () => false,
      effectiveGate: () => ({ tier: "member", level: 0 }),
      gateForResource: () => ({ tier: "member", level: 0 }),
      postGate: () => ({ tier: "free", level: 0 }),
      resolveEffectiveGate: () => ({ allowed: false }),
      gateTierRank: () => 0,
    };
    await mediaAccessForKey("community/x.png",
      { id: "c1", visibility: "public" }, null, base as never);
    const referenceQueries = sqls.filter((s) => s.includes("UNION ALL"));
    expect(referenceQueries.length).toBeGreaterThan(1);
    for (const sql of referenceQueries) {
      expect(sql.split("UNION ALL").length).toBeLessThanOrEqual(4);
      // D1 rejects LIKE with a full UUID pattern ("pattern too
      // complex"); the scan is instr() substring only.
      expect(sql).not.toContain(" LIKE ");
      expect(sql).toContain("instr(");
    }
  });
});

describe("Fase 10 storeUpload one door", () => {
  test("quota, record-failure cleanup, human+MCP same door", async () => {
    const { storeUpload, UploadError } = await import(
      "../src/uploads");
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47,
      0x0d, 0x0a, 0x1a, 0x0a, ...new Array(64).fill(0)]);
    const base = {
      userId: "u1", isStaff: false, filename: "a.png",
      mime: "image/png", size: png.length, head: png, data: png,
    };
    const stored = new Map<string, unknown>();
    const media = {
      put: async (k: string, d: unknown) => { stored.set(k, d); },
      delete: async (k: string) => { stored.delete(k); },
    };
    // Member quota exceeded: 429, nothing stored.
    await expect(storeUpload({ ...base, media,
      record: async () => {},
      quotaExceeded: async () => true }))
      .rejects.toMatchObject({ status: 429 });
    expect(stored.size).toBe(0);
    // Staff skips member quota.
    const ok = await storeUpload({ ...base, isStaff: true, media,
      record: async () => {},
      quotaExceeded: async () => true });
    expect(ok.url).toContain("/api/community/media/community/");
    expect(stored.size).toBe(1);
    // Record failure removes the object (no orphan leak).
    await expect(storeUpload({ ...base, media,
      record: async () => { throw new Error("db down"); },
      quotaExceeded: async () => false }))
      .rejects.toBeInstanceOf(UploadError);
    expect(stored.size).toBe(1);
    // SVG rejected before storage.
    await expect(storeUpload({ ...base, media,
      filename: "a.svg", mime: "image/svg+xml",
      record: async () => {}, quotaExceeded: async () => false }))
      .rejects.toMatchObject({ status: 400 });
    // One door lock (reason: duplicated upload logic in the human
    // route or MCP handler drifts caps/quota from the owner).
    const route = readFileSync(
      "src/pages/api/community/upload.ts", "utf8");
    const write = readFileSync(
      "plugins/community/src/mcp/write.ts", "utf8");
    expect(route).not.toContain("uploadSpecForMime");
    expect(route).not.toContain("matchesMagicBytes");
    expect(write).not.toContain("matchesMagicBytes");
  });
});
