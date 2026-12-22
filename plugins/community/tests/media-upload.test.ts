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
    expect(route).toContain("uploadSpecForMime");
    // PDF inline for reading, office/ZIP attachment (phase E).
    expect(route).toContain('spec.ext === "pdf"');
    expect(route).toContain("inline; filename=");
    expect(route).toContain("attachment; filename=");
    expect(route).toContain("file.stream()");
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
