// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  downgradePortableToProfile, humanPortableError, legacyTextToPortable,
  normalizeRichBody, portableCharCount, portableDrift, portableToPlain,
  renderPortableEmailHtml, renderPortableHtml, truncatePortable,
  validatePortableText, verifyPortableBackfill, type PortableText,
} from "../src/portable";
import {
  EDITOR_PROFILES, charCountState, downgradeWarnings, editorProfile,
  starterKitSwitches,
} from "../src/editor-profiles";
import {
  DRAFT_TTL_MS, clearDraft, draftKey, loadDraft, pruneDrafts, saveDraft,
  type DraftStorage,
} from "../src/editor-drafts";
import { cleanPastedHtml } from "../src/editor-paste";
import {
  uploadMediaWithRetry, uploadImages, validateImageFile,
} from "../src/media/upload-client";
import { publicComment, publicCourse, publicPost } from "../src/mcp/guard";
import { renderEmail } from "../src/email";

const src = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const pt = (text: string): PortableText => legacyTextToPortable(text);

describe("ED-35 explicit profiles aligned with PT allowlist", () => {
  test("member code allowed in editor and server (D4)", () => {
    expect(EDITOR_PROFILES.member.marks).toContain("code");
    expect(starterKitSwitches(EDITOR_PROFILES.member).code).toEqual({});
    expect(starterKitSwitches(EDITOR_PROFILES.member).heading).toBe(false);
    const v = validatePortableText(pt("use `code` here"), "member");
    expect(v.ok).toBe(true);
  });
  test("admin/lesson supersets, limits from PORTABLE_LIMITS", () => {
    expect(EDITOR_PROFILES.admin.blocks).toContain("code");
    expect(EDITOR_PROFILES.admin.blocks).toContain("divider");
    expect(EDITOR_PROFILES.lesson.blocks).toContain("table");
    expect(EDITOR_PROFILES.lesson.listItems).toContain("task");
    expect(EDITOR_PROFILES.member.maxChars).toBe(10_000);
    expect(editorProfile("nope").name).toBe("member");
    expect(editorProfile("admin").host).toBe("wysiwyg");
    expect(editorProfile("lesson").host).toBe("wysiwyg");
  });
  test("downgrade warnings instead of silent loss", () => {
    const rich = pt("## Title\n\n- [x] done");
    const warnings = downgradeWarnings(rich, EDITOR_PROFILES.member);
    expect(warnings.join(" ")).toContain("Headings");
    expect(warnings.join(" ")).toContain("Checklists");
    expect(downgradeWarnings(rich, EDITOR_PROFILES.lesson)).toEqual([]);
    // Table/task are lossless at lesson profile (skin injects the
    // nodes into the one core, Kontrak G); poorer profiles warn.
    const table: PortableText = [{ _type: "table", _key: "t1", rows: [
      { _key: "r1", cells: [{ _key: "c1", markDefs: [], children: [
        { _type: "span", _key: "s1", text: "A", marks: [] }] }] }] }];
    expect(downgradeWarnings(table, EDITOR_PROFILES.lesson)).toEqual([]);
    expect(downgradeWarnings(table, EDITOR_PROFILES.admin).length).toBe(1);
  });
  test("char count near/over (ED-38)", () => {
    expect(charCountState(100, EDITOR_PROFILES.member).near).toBe(false);
    expect(charCountState(9_500, EDITOR_PROFILES.member).near).toBe(true);
    expect(charCountState(10_001, EDITOR_PROFILES.member).over).toBe(true);
  });
});

describe("ED-37 drafts per account/surface/id + expiry", () => {
  const mem = (): DraftStorage & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v); },
      removeItem: (k) => { map.delete(k); },
      key: (i) => [...map.keys()][i] ?? null,
      get length() { return map.size; },
    };
  };
  test("account isolation: owner draft never restores for member", () => {
    const s = mem();
    const owner = draftKey({ accountId: "owner1", surface: "composer", contentId: "new", field: "content" });
    const member = draftKey({ accountId: "member1", surface: "composer", contentId: "new", field: "content" });
    expect(owner).not.toBe(member);
    saveDraft(s, owner, pt("owner secret draft"), 1_000);
    expect(loadDraft(s, member, 2_000)).toBeNull();
    expect(portableToPlain(loadDraft(s, owner, 2_000)!)).toContain("owner secret");
    // Different content id also isolated.
    const other = draftKey({ accountId: "owner1", surface: "composer", contentId: "post9", field: "content" });
    expect(loadDraft(s, other, 2_000)).toBeNull();
  });
  test("expiry + legacy prune + clear", () => {
    const s = mem();
    const key = draftKey({ accountId: "a", surface: "comment", contentId: "p1" });
    saveDraft(s, key, pt("hello"), 1_000);
    expect(loadDraft(s, key, 1_000 + DRAFT_TTL_MS + 1)).toBeNull();
    expect(s.map.has(key)).toBe(false);
    s.setItem("wys-draft:/community/sdq:content:0", "[]");
    saveDraft(s, key, pt("fresh"), 5_000);
    expect(pruneDrafts(s, 6_000)).toBe(1); // legacy only
    expect(loadDraft(s, key, 6_000)).not.toBeNull();
    clearDraft(s, key);
    expect(loadDraft(s, key, 6_000)).toBeNull();
  });
});

describe("ED-39 paste cleanup", () => {
  test("Google Docs/Word styles stripped, formatting kept", () => {
    const html = `<b id="docs-internal-guid-x"><p class="MsoNormal" style="font-family:Arial;color:red">`
      + `<span style="font-weight:700">Bold</span> and <a href="https://example.com" onclick="x()">link</a></p>`
      + `<h1 style="font-size:32px">Head</h1><script>alert(1)</script></b>`;
    const member = cleanPastedHtml(html, EDITOR_PROFILES.member);
    expect(member.html).not.toContain("style=");
    expect(member.html).not.toContain("class=");
    expect(member.html).not.toContain("script");
    expect(member.html).not.toContain("onclick");
    expect(member.html).toContain("<p>");
    expect(member.html).toContain('href="https://example.com"');
    // Member: heading demoted to paragraph; admin: h2.
    expect(member.html).not.toContain("<h2>");
    expect(cleanPastedHtml(html, EDITOR_PROFILES.admin).html).toContain("<h2>");
  });
  test("external images removed, own media kept, unsafe links unwrapped", () => {
    const html = `<p>a</p><img src="https://evil.example/x.png" alt="x">`
      + `<img src="/api/community/media/community/abc-123.png" alt="mine">`
      + `<a href="javascript:alert(1)">click</a>`;
    const out = cleanPastedHtml(html, EDITOR_PROFILES.member);
    expect(out.removedImages).toBe(1);
    expect(out.html).not.toContain("evil.example");
    expect(out.html).toContain("/api/community/media/community/abc-123.png");
    expect(out.html).not.toContain("javascript:");
    expect(out.html).toContain("click");
  });
});

describe("ED-23 upload validation/retry/multi", () => {
  const file = (name: string, type = "image/png", size = 100) =>
    new File([new Uint8Array(size)], name, { type });
  test("human validation errors before send", () => {
    expect(validateImageFile(file("a.txt", "text/plain"))).toContain("Images only");
    expect(validateImageFile(file("a.png", "image/png", 6 * 1024 * 1024))).toContain("too large");
    expect(validateImageFile(file("a.png"))).toBeNull();
  });
  test("retry then success; server verdict not retried", async () => {
    let calls = 0;
    const url = (await uploadMediaWithRetry(file("a.png"), {
      sleep: async () => {},
      transport: async (_f, onProgress) => {
        calls++;
        onProgress(0.5);
        if (calls < 3) throw new Error("network");
        return "/api/community/media/community/x.png";
      },
    })).url;
    expect(url).toContain("x.png");
    expect(calls).toBe(3);
    let verdictCalls = 0;
    await expect(uploadMediaWithRetry(file("a.png"), {
      sleep: async () => {},
      transport: async () => { verdictCalls++; throw new Error("Daily upload limit reached (20 files / 50 MB)"); },
    })).rejects.toThrow("Daily upload limit");
    expect(verdictCalls).toBe(1);
  });
  test("multi-file: one failure does not block the rest, order kept", async () => {
    const results = await uploadImages([file("1.png"), file("2.png"), file("3.png")], {
      sleep: async () => {},
      attempts: 1,
      transport: async (f) => {
        if (f.name === "2.png") throw new Error("boom");
        return `/api/community/media/community/${f.name}`;
      },
    });
    expect(results.map((r) => r.url ?? r.error)).toEqual([
      "/api/community/media/community/1.png", "boom",
      "/api/community/media/community/3.png",
    ]);
  });
});

describe("ED-38/42 human errors, legacy validation, drift/backfill", () => {
  test("humanPortableError translates limits", () => {
    expect(humanPortableError(["$: too many images (11 > 10)"], "member"))
      .toBe("Too many images — keep it to 10 or fewer.");
    expect(humanPortableError(["$[0]: unsafe or invalid href"], "member"))
      .toContain("not a valid web address");
    expect(humanPortableError(["$[0].children[0].marks: mark \"highlight\" is not allowed in member profile"], "member"))
      .toContain("not available here");
  });
  test("normalizeRichBody rejects with human message, not paths", () => {
    const manyImages = Array.from({ length: 11 }, (_, i) => ({
      _type: "image", _key: `i${i}`, src: `/api/community/media/community/${i}.png`,
    }));
    expect(() => normalizeRichBody("", JSON.stringify(manyImages), "member"))
      .toThrow("Too many images — keep it to 10 or fewer.");
  });
  test("legacy path downgrades + validates (heading in member post)", () => {
    const out = normalizeRichBody("## Heading\n\nbody", undefined, "member");
    const parsed = JSON.parse(out.body_pt) as PortableText;
    expect(validatePortableText(parsed, "member").ok).toBe(true);
    expect(portableToPlain(parsed)).toContain("Heading");
    expect(portableDrift(out.body, out.body_pt, "member").ok).toBe(true);
  });
  test("admin PT forwarded explicitly keeps labeled link (ED-36)", () => {
    const adminPt: PortableText = [{ _type: "block", _key: "b1", style: "h2",
      markDefs: [{ _type: "link", _key: "l1", href: "https://example.com" }],
      children: [{ _type: "span", _key: "s1", text: "Read this", marks: ["l1"] }] }];
    const out = normalizeRichBody("Read this (https://example.com)",
      JSON.stringify(adminPt), "admin");
    expect(JSON.parse(out.body_pt)[0].style).toBe("h2");
    expect(renderPortableHtml(JSON.parse(out.body_pt)))
      .toContain('<a href="https://example.com"');
  });
  test("drift + backfill verification counts", () => {
    const good = normalizeRichBody("hello **world**", undefined, "member");
    expect(portableDrift(good.body, good.body_pt, "member").ok).toBe(true);
    expect(portableDrift("hello", "", "member").issues).toContain("missing_pt");
    expect(portableDrift("different", good.body_pt, "member").issues)
      .toContain("plain_mismatch");
    expect(portableDrift("x", "{nope", "member").issues).toContain("invalid_json");
    const report = verifyPortableBackfill([
      { id: "1", body: good.body, body_pt: good.body_pt },
      { id: "2", body: "legacy", body_pt: "" },
      { id: "3", body: "x", body_pt: "{bad" },
      { id: "4", body: "other", body_pt: good.body_pt },
    ], "member");
    expect(report).toMatchObject({ total: 4, ok: 1, missing: 1, invalid: 1, drift: 1 });
    expect(report.problemIds).toEqual(["2", "3", "4"]);
  });
  test("downgradePortableToProfile keeps visible text", () => {
    const rich = pt("## Head\n\n```\ncode()\n```\n\n---\n\n- [x] task");
    const down = downgradePortableToProfile(rich, "member");
    expect(validatePortableText(down, "member").ok).toBe(true);
    const plain = portableToPlain(down);
    expect(plain).toContain("Head");
    expect(plain).toContain("code()");
    expect(plain).toContain("task");
  });
});

describe("ED-25/32/33 media facade, lesson preview, email PT", () => {
  const media: PortableText = [
    { _type: "block", _key: "b1", style: "normal", markDefs: [],
      children: [{ _type: "span", _key: "s1", text: "Intro text here", marks: [] }] },
    { _type: "youtube", _key: "y1", videoId: "dQw4w9WgXcQ" },
    { _type: "image", _key: "i1", src: "/api/community/media/community/abc-123.png", alt: "pic" },
    { _type: "block", _key: "b2", style: "normal", markDefs: [],
      children: [{ _type: "span", _key: "s2", text: "Secret gated ending", marks: [] }] },
  ];
  test("facade is the only render: thumbnail link, no iframe", () => {
    const facade = renderPortableHtml(media, { youtube: "facade" });
    expect(facade).toContain("data-media-facade");
    expect(facade).toContain("i.ytimg.com/vi/dQw4w9WgXcQ");
    expect(facade).not.toContain("<iframe");
    expect(facade).toContain('loading="lazy"');
    expect(renderPortableHtml(media)).not.toContain("<iframe");
  });
  test("gate preview truncatePortable does not leak the ending", () => {
    const budget = Math.floor(portableCharCount(media) * 0.3);
    const preview = truncatePortable(media, budget)
      .filter((b) => b._type !== "image" && b._type !== "youtube");
    const html = renderPortableHtml(preview, { youtube: "facade" });
    expect(html).not.toContain("Secret gated");
    expect(html).not.toContain("abc-123");
  });
  test("mention lock prefix from lockedMentions", () => {
    const withMention: PortableText = [{ _type: "block", _key: "b1", style: "normal",
      markDefs: [], children: [{ _type: "mention", _key: "m1", id: "l9",
        label: "VIP Lesson", kind: "lesson", href: "/community/sdq/classroom/c1?lesson=l9" }] }];
    // C15 S1: lock is inline SVG (one icon pattern), never emoji;
    // the honest title text stays.
    const lockedHtml = renderPortableHtml(withMention,
      { lockedMentions: new Set(["lesson:l9"]) });
    expect(lockedHtml.indexOf("<svg")).toBeGreaterThanOrEqual(0);
    expect(lockedHtml.indexOf("<svg"))
      .toBeLessThan(lockedHtml.indexOf("VIP Lesson"));
    expect(lockedHtml).not.toContain("🔒");
    expect(renderPortableHtml(withMention)).not.toContain("<svg");
  });
  test("email HTML: anchor on label, absolute media, text keeps URL", () => {
    const ann = pt("Read [the guide](https://example.com/guide) now\n\n- one\n- two");
    const html = renderPortableEmailHtml(ann, "https://dev.ilhamsafari.com");
    expect(html).toContain('<a href="https://example.com/guide"');
    expect(html).toContain(">the guide</a>");
    expect(html).toContain("<li");
    const email = renderEmail({
      subject: "s", heading: "Hi", body: portableToPlain(ann),
      bodyPt: JSON.stringify(ann), ctaLabel: "Read", ctaPath: "/community/sdq/feed/x",
    }, "https://dev.ilhamsafari.com", null);
    expect(email.html).toContain(">the guide</a>");
    expect(email.text).toContain("the guide (https://example.com/guide)");
    const img = renderPortableEmailHtml(
      [{ _type: "image", _key: "i1", src: "/api/community/media/community/abc-123.png", alt: "p" }],
      "https://dev.ilhamsafari.com");
    expect(img).toContain("https://dev.ilhamsafari.com/api/community/media/");
  });
});

describe("ED-34/36/43 wiring (source-level)", () => {
  test("layout lazy-loads editor, no static wysiwyg import", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain("installLazyEditors");
    expect(layout).not.toContain('import "../../plugins/community/src/wysiwyg"');
    expect(layout).toContain("data-editor-account");
    const loader = src("plugins/community/src/editor-loader.ts");
    expect(loader).toContain('import("./wysiwyg")');
    expect(loader).not.toContain('from "@tiptap');
  });
  test("pages use loader, calendar forwards description_pt as admin", () => {
    for (const page of [
      "src/pages/community/[slug]/index.astro",
      "src/pages/community/[slug]/calendar.astro",
      "src/components/community/CommentThread.astro",
    ]) {
      const code = src(page);
      expect(code).toContain("editor-loader");
      expect(code).not.toContain("initWysiwyg");
    }
    const calendar = src("src/pages/community/[slug]/calendar.astro");
    expect(calendar).toContain('data-profile="admin"');
    expect(calendar).toContain("description_pt: String(fd.get(\"description_pt\")");
  });
  test("lesson page renders PT, no static-renderer", () => {
    const lesson = src("src/pages/community/[slug]/classroom/[course].astro");
    expect(lesson).toContain("lockedLessonPreview"); // Fase 3: one teaser owner
    expect(lesson).toContain('youtube: "facade"');
    expect(lesson).not.toContain("static-renderer");
    expect(lesson).not.toContain("truncateTiptapPreview");
  });
  test("MCP shapes carry parsed PT beside plain", () => {
    const post = publicPost({
      id: "p1", author_id: "u1", author_name: "A", category_slug: "c",
      category_label: "C", title: "T", body: "hi", body_pt: JSON.stringify(pt("hi")),
      status: "published", pinned: 0, like_count: 0, comment_count: 0,
      created_at: "", last_comment_at: null,
    } as never);
    expect(Array.isArray(post.body_pt)).toBe(true);
    const comment = publicComment({
      id: "c1", parent_id: null, author_id: "u1", author_name: "A",
      body: "hi", body_pt: JSON.stringify(pt("hi")), status: "published",
      like_count: 0, created_at: "",
    } as never);
    expect(Array.isArray(comment.body_pt)).toBe(true);
    const course = publicCourse({
      id: "co1", title: "C", description: "d",
      description_pt: JSON.stringify(pt("d")), cover_url: "",
      status: "published", sort_order: 0,
      lesson_count: 0, done_count: 0, completions: 0,
    } as never, { gate: { overrides: new Set(), tier: "standard", level: 1, activeMember: true }, staff: false } as never);
    expect(Array.isArray(course.description_pt)).toBe(true);
    const memberRead = src("plugins/community/src/mcp/member-read.ts");
    expect(memberRead).toContain("preview_pt");
    expect(memberRead).not.toContain("truncateTiptapPreview");
  });
});
