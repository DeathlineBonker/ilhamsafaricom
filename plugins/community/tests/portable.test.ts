// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  legacyTextToPortable, portableToPlain, portableToTiptapJson,
  renderPortableHtml, sanitizePortableHref, tiptapJsonToPortable,
  truncatePortable, validatePortableText,
  type PortableText,
} from "../src/portable";

const MEDIA = "/api/community/media/community/abc-123.png";
const YT_ID = "dQw4w9WgXcQ";

/** Strip _keys so round-trips compare content, not key assignment. */
const stripKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(stripKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => k !== "_key")
        // mark references are _keys too; normalize link marks to "link"
        .map(([k, val]) => [k, k === "marks" && Array.isArray(val)
          ? val.map((m) => (["strong", "em", "code", "underline",
              "strike-through", "highlight"].includes(m as string) ? m : "link"))
          : stripKeys(val)]),
    );
  }
  return v;
};

const memberDoc: PortableText = [
  { _type: "block", _key: "a", style: "normal",
    markDefs: [{ _type: "link", _key: "l1", href: "https://example.com/x" }],
    children: [
      { _type: "span", _key: "s1", text: "Hello ", marks: [] },
      { _type: "span", _key: "s2", text: "bold", marks: ["strong"] },
      { _type: "span", _key: "s3", text: " and ", marks: [] },
      { _type: "span", _key: "s4", text: "link", marks: ["l1", "em"] },
      { _type: "span", _key: "s5", text: " ", marks: [] },
      { _type: "mention", _key: "m1", id: "henry", label: "henry", kind: "member" },
    ] },
  { _type: "block", _key: "b", style: "blockquote", markDefs: [],
    children: [{ _type: "span", _key: "s6", text: "quoted", marks: [] }] },
  { _type: "block", _key: "c", style: "normal", listItem: "bullet", level: 1,
    markDefs: [], children: [{ _type: "span", _key: "s7", text: "one", marks: [] }] },
  { _type: "block", _key: "d", style: "normal", listItem: "bullet", level: 2,
    markDefs: [], children: [{ _type: "span", _key: "s8", text: "nested", marks: [] }] },
  { _type: "image", _key: "e", src: MEDIA, alt: "pic" },
  { _type: "youtube", _key: "f", videoId: YT_ID },
];

const lessonDoc: PortableText = [
  { _type: "block", _key: "h", style: "h2", markDefs: [],
    children: [{ _type: "span", _key: "s1", text: "Title", marks: [] }] },
  { _type: "block", _key: "t1", style: "normal", listItem: "task", level: 1,
    checked: true, markDefs: [],
    children: [{ _type: "span", _key: "s2", text: "done", marks: [] }] },
  { _type: "block", _key: "t2", style: "normal", listItem: "task", level: 1,
    checked: false, markDefs: [],
    children: [{ _type: "span", _key: "s3", text: "todo", marks: [] }] },
  { _type: "code", _key: "c", code: "const x = 1;", language: "ts" },
  { _type: "divider", _key: "d" },
  { _type: "table", _key: "tb", rows: [
    { _key: "r1", cells: [
      { _key: "c1", header: true, markDefs: [],
        children: [{ _type: "span", _key: "s4", text: "A", marks: [] }] },
      { _key: "c2", header: true, markDefs: [],
        children: [{ _type: "span", _key: "s5", text: "B", marks: [] }] },
    ] },
    { _key: "r2", cells: [
      { _key: "c3", markDefs: [],
        children: [{ _type: "span", _key: "s6", text: "1", marks: [] }] },
      { _key: "c4", markDefs: [{ _type: "link", _key: "l1", href: "/community/sdq" }],
        children: [{ _type: "span", _key: "s7", text: "home", marks: ["l1"] }] },
    ] },
  ] },
  { _type: "block", _key: "p", style: "normal", markDefs: [],
    children: [
      { _type: "span", _key: "s8", text: "See ", marks: [] },
      { _type: "mention", _key: "m1", id: "l1", label: "Lesson One",
        kind: "lesson", href: "/community/sdq/classroom/c1?lesson=l1" },
    ] },
];

describe("validatePortableText allowlist", () => {
  test("member/admin/lesson profiles accept their own shapes", () => {
    expect(validatePortableText(memberDoc, "member").ok).toBe(true);
    expect(validatePortableText(lessonDoc, "lesson").ok).toBe(true);
    expect(validatePortableText([], "member")).toEqual({ ok: true, value: [] });
  });

  test("table/task/code/divider rejected below their profile; heading is member post content (Batch C)", () => {
    const table = lessonDoc.filter((b) => b._type === "table");
    expect(validatePortableText(table, "member").ok).toBe(false);
    expect(validatePortableText(table, "admin").ok).toBe(false);
    const task = lessonDoc.filter((b) => b._type === "block" && b.listItem === "task");
    expect(validatePortableText(task, "admin").ok).toBe(false);
    const h2 = lessonDoc.filter((b) => b._type === "block" && b.style === "h2");
    expect(validatePortableText(h2, "member").ok).toBe(true);
    expect(validatePortableText(h2, "admin").ok).toBe(true);
    expect(validatePortableText([{ _type: "divider" }], "member").ok).toBe(false);
    expect(validatePortableText([{ _type: "divider" }], "admin").ok).toBe(true);
    expect(validatePortableText(
      [{ _type: "code", code: "x" }], "member").ok).toBe(false);
  });

  test("unknown block/inline/mark/field types rejected (html, iframe)", () => {
    for (const bad of [
      [{ _type: "html", html: "<script>alert(1)</script>" }],
      [{ _type: "iframe", src: "https://evil.example" }],
      [{ _type: "block", style: "normal", children: [
        { _type: "rawHtml", html: "<b>x</b>" }] }],
      [{ _type: "block", style: "normal", children: [
        { _type: "span", text: "x", marks: ["blink"] }] }],
      [{ _type: "block", style: "normal", onClick: "x", children: [] }],
      [{ _type: "block", style: "h1", children: [] }],
      [{ _type: "block", style: "normal", children: [
        { _type: "span", text: "x", marks: ["missing-def"] }] }],
      "not an array",
      [null],
      [{ children: [] }],
    ]) {
      expect(validatePortableText(bad, "lesson").ok).toBe(false);
    }
  });

  test("unsafe hrefs and image srcs rejected, safe ones kept", () => {
    const withHref = (href: string) => [{
      _type: "block", style: "normal",
      markDefs: [{ _type: "link", _key: "l", href }],
      children: [{ _type: "span", text: "x", marks: ["l"] }],
    }];
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>",
      "vbscript:x", "//evil.example/x", "https://user:pass@example.com/",
      "java\tscript:alert(1)", "\\\\evil.example", "file:///etc/passwd"])
      expect(validatePortableText(withHref(bad), "member").ok).toBe(false);
    for (const good of ["https://example.com/a?b=1", "http://example.com",
      "mailto:henry@example.com", "/community/sdq/feed/p1", "#section",
      "?lesson=l1", "relative/path"])
      expect(validatePortableText(withHref(good), "member").ok).toBe(true);

    for (const bad of ["http://example.com/a.png", "data:image/png;base64,x",
      "javascript:alert(1)", "//example.com/a.png", "/etc/passwd",
      "/api/community/media/../secret.png"])
      expect(validatePortableText([{ _type: "image", src: bad }], "member").ok)
        .toBe(false);
    expect(validatePortableText(
      [{ _type: "image", src: "https://cdn.example.com/a.png" }], "member").ok)
      .toBe(true);
    expect(validatePortableText([{ _type: "image", src: MEDIA }], "member").ok)
      .toBe(true);
  });

  test("youtube id, mention shape, duplicate keys, limits", () => {
    expect(validatePortableText(
      [{ _type: "youtube", videoId: YT_ID }], "member").ok).toBe(true);
    expect(validatePortableText(
      [{ _type: "youtube", videoId: 'x"><script>' }], "member").ok).toBe(false);
    const mention = (m: object) => [{ _type: "block", style: "normal",
      children: [{ _type: "mention", ...m }] }];
    expect(validatePortableText(
      mention({ id: "u1", label: "Henry" }), "member").ok).toBe(true);
    expect(validatePortableText(
      mention({ id: "u1", label: "Henry", kind: "admin" }), "member").ok).toBe(false);
    expect(validatePortableText(
      mention({ id: "", label: "Henry" }), "member").ok).toBe(false);
    expect(validatePortableText(
      mention({ id: "u1", label: "Henry", href: "javascript:x" }), "member").ok)
      .toBe(false);
    expect(validatePortableText([
      { _type: "divider", _key: "same" }, { _type: "divider", _key: "same" },
    ], "admin").ok).toBe(false);
    // member char limit 10k
    expect(validatePortableText([{ _type: "block", style: "normal",
      children: [{ _type: "span", text: "x".repeat(10_001), marks: [] }] }],
      "member").ok).toBe(false);
    // member youtube limit 3
    expect(validatePortableText(
      Array.from({ length: 4 }, () => ({ _type: "youtube", videoId: YT_ID })),
      "member").ok).toBe(false);
  });

  test("normalization fills defaults and returns a copy", () => {
    const input = [{ _type: "block", children: [{ _type: "span", text: "hi" }] }];
    const out = validatePortableText(input, "member");
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.value[0]).toMatchObject({ style: "normal", markDefs: [] });
      expect((out.value[0] as any)._key).toBeTruthy();
      expect((out.value[0] as any).children[0].marks).toEqual([]);
    }
    expect(input[0]).not.toHaveProperty("_key");
  });

  test("sanitizePortableHref", () => {
    expect(sanitizePortableHref(" https://example.com ")).toBe("https://example.com");
    expect(sanitizePortableHref("javascript:alert(1)")).toBeNull();
    expect(sanitizePortableHref(42)).toBeNull();
  });
});

describe("tiptap <-> portable round-trip", () => {
  test("member doc survives PT -> TipTap -> PT", () => {
    const back = tiptapJsonToPortable(portableToTiptapJson(memberDoc));
    // Legacy image/youtube blocks round-trip as media (R1: new writes media only).
    const expected = memberDoc.map((b: any) => b._type === "image"
      ? { _type: "media", _key: b._key, kind: "image", src: b.src, ...(b.alt ? { alt: b.alt } : {}) }
      : b._type === "youtube"
        ? { _type: "media", _key: b._key, kind: "embed", provider: "youtube", providerId: b.videoId }
        : b);
    expect(stripKeys(back)).toEqual(stripKeys(expected as any));
    expect(validatePortableText(back, "member").ok).toBe(true);
  });

  test("lesson doc (table/task/code/mention) survives round-trip", () => {
    const back = tiptapJsonToPortable(portableToTiptapJson(lessonDoc));
    expect(stripKeys(back)).toEqual(stripKeys(lessonDoc));
    expect(validatePortableText(back, "lesson").ok).toBe(true);
  });

  test("tiptap doc converts: marks, heading clamp, youtube, image, lists", () => {
    const pt = tiptapJsonToPortable({ type: "doc", content: [
      { type: "heading", attrs: { level: 1 },
        content: [{ type: "text", text: "Big" }] },
      { type: "paragraph", content: [
        { type: "text", text: "a " },
        { type: "text", text: "b", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "hardBreak" },
        { type: "text", text: "c", marks: [
          { type: "link", attrs: { href: "https://example.com" } }] },
        { type: "text", text: "d", marks: [
          { type: "link", attrs: { href: "javascript:alert(1)" } }] },
      ] },
      { type: "orderedList", content: [
        { type: "listItem", content: [
          { type: "paragraph", content: [{ type: "text", text: "first" }] }] },
      ] },
      { type: "image", attrs: { src: MEDIA, alt: "p" } },
      { type: "image", attrs: { src: "javascript:alert(1)" } },
      { type: "youtube", attrs: { src: `https://youtu.be/${YT_ID}` } },
      { type: "paragraph" },
    ] });
    expect(pt[0]).toMatchObject({ _type: "block", style: "h2" });
    const para = pt[1] as any;
    expect(para.children.map((c: any) => c.text)).toEqual(["a ", "b", "\n", "c", "d"]);
    expect(para.children[1].marks).toEqual(["strong", "em"]);
    expect(para.markDefs).toHaveLength(1); // javascript: link dropped, text kept
    expect(pt[2]).toMatchObject({ listItem: "number", level: 1 });
    expect(pt[3]).toMatchObject({ _type: "media", kind: "image", src: MEDIA });
    expect(pt[4]).toMatchObject({ _type: "media", kind: "embed", provider: "youtube", providerId: YT_ID });
    expect(pt).toHaveLength(5); // trailing empty paragraph trimmed
  });

  test("resourceMention and member mention map both ways", () => {
    const pt = tiptapJsonToPortable({ type: "doc", content: [
      { type: "paragraph", content: [
        { type: "resourceMention", attrs: { kind: "course", id: "c1",
          title: "Course", href: "/community/sdq/classroom/c1" } },
        { type: "mention", attrs: { id: "u1", label: "henry", kind: "member" } },
      ] },
    ] });
    const children = (pt[0] as any).children;
    expect(children[0]).toMatchObject({ _type: "mention", id: "c1",
      label: "Course", kind: "course", href: "/community/sdq/classroom/c1" });
    expect(children[1]).toMatchObject({ _type: "mention", id: "u1", label: "henry" });
    const doc = portableToTiptapJson(pt) as any;
    expect(doc.content[0].content[0].type).toBe("resourceMention");
    expect(doc.content[0].content[1].type).toBe("mention");
  });

  test("empty portable -> doc with one paragraph; garbage -> []", () => {
    expect(portableToTiptapJson([])).toEqual(
      { type: "doc", content: [{ type: "paragraph" }] });
    expect(tiptapJsonToPortable(null)).toEqual([]);
    expect(tiptapJsonToPortable({ type: "doc", content: [
      { type: "unknownWidget", content: [
        { type: "paragraph", content: [{ type: "text", text: "kept" }] }] },
    ] })).toHaveLength(1);
  });
});

describe("legacy text", () => {
  test("markers, media/youtube own lines, mention, bare link", () => {
    const pt = legacyTextToPortable([
      "Hello **bold** and *italic* @henry",
      MEDIA,
      `https://www.youtube.com/watch?v=${YT_ID}`,
      "See https://example.com/page for more",
    ].join("\n"));
    expect(validatePortableText(pt, "member").ok).toBe(true);
    const first = pt[0] as any;
    expect(first.children.map((c: any) => c.text ?? `@${c.label}`))
      .toEqual(["Hello ", "bold", " and ", "italic", " ", "@henry"]);
    expect(first.children[1].marks).toEqual(["strong"]);
    expect(first.children[3].marks).toEqual(["em"]);
    expect(first.children[5]).toMatchObject(
      { _type: "mention", id: "henry", label: "henry", kind: "member" });
    expect(pt[1]).toMatchObject({ _type: "media", kind: "image", src: MEDIA });
    expect(pt[2]).toMatchObject({ _type: "media", kind: "embed", providerId: YT_ID });
    const last = pt[3] as any;
    expect(last.markDefs[0].href).toBe("https://example.com/page");
  });

  test("inline media/youtube split the paragraph; image URL line is image", () => {
    const pt = legacyTextToPortable(
      `before ${MEDIA} after\nhttps://cdn.example.com/pic.jpg`);
    expect(pt.map((b) => b._type)).toEqual(["block", "media", "block", "media"]);
    const yt = legacyTextToPortable(`watch https://youtu.be/${YT_ID} now`);
    expect(yt.map((b) => b._type)).toEqual(["block", "media", "block"]);
  });

  test("headings, quote, lists, task, divider, code fence", () => {
    const pt = legacyTextToPortable([
      "## Head", "> quoted", "- a", "  - nested", "1. first",
      "- [x] done", "---", "```ts", "let a = 1;", "```",
    ].join("\n\n"));
    expect(validatePortableText(pt, "lesson").ok).toBe(true);
    expect(pt[0]).toMatchObject({ style: "h2" });
    expect(pt[1]).toMatchObject({ style: "blockquote" });
    expect(pt[2]).toMatchObject({ listItem: "bullet", level: 1 });
    expect(pt[3]).toMatchObject({ listItem: "bullet", level: 2 });
    expect(pt[4]).toMatchObject({ listItem: "number" });
    expect(pt[5]).toMatchObject({ listItem: "task", checked: true });
    expect(pt[6]).toMatchObject({ _type: "divider" });
    expect(pt[7]).toMatchObject({ _type: "code", code: "let a = 1;", language: "ts" });
  });

  test("plain projection round-trips through legacy parser", () => {
    const plain = portableToPlain(memberDoc);
    expect(plain).toContain("**bold**");
    expect(plain).toContain("@henry");
    expect(plain).toContain(`\n\n${MEDIA}\n\n`);
    expect(plain).toContain(`https://www.youtube.com/watch?v=${YT_ID}`);
    const back = legacyTextToPortable(plain);
    // Link label != href projects as "label (href)" -> text + bare link,
    // so compare the structural skeleton rather than exact spans.
    expect(back.map((b) => b._type)).toEqual(memberDoc.map((b) => b._type === "image" || b._type === "youtube" ? "media" : b._type));
    expect(validatePortableText(back, "member").ok).toBe(true);

    const lessonPlain = portableToPlain(lessonDoc);
    expect(lessonPlain).toContain("## Title");
    expect(lessonPlain).toContain("- [x] done");
    expect(lessonPlain).toContain("A\tB");
    const lessonBack = legacyTextToPortable(lessonPlain);
    expect(validatePortableText(lessonBack, "lesson").ok).toBe(true);
  });

  test("legacy empty / whitespace -> []", () => {
    expect(legacyTextToPortable("")).toEqual([]);
    expect(legacyTextToPortable("  \n\n ")).toEqual([]);
  });
});

describe("renderPortableHtml XSS safety", () => {
  test("text and attributes escaped, unsafe href/src dropped", () => {
    const evil = [
      { _type: "block", _key: "a", style: "normal",
        markDefs: [{ _type: "link", _key: "l", href: "javascript:alert(1)" }],
        children: [
          { _type: "span", _key: "s1",
            text: '<script>alert("x")</script>', marks: ["l"] },
          { _type: "mention", _key: "m1", id: 'x" onmouseover="alert(1)',
            label: "<img src=x onerror=alert(1)>", kind: "member" },
        ] },
      { _type: "image", _key: "i", src: 'x" onerror="alert(1)', alt: '"><svg>' },
      { _type: "html", _key: "h", html: "<script>alert(1)</script>" },
      { _type: "iframe", _key: "f", src: "https://evil.example" },
      { _type: "youtube", _key: "y", videoId: 'x"><script>alert(1)</script>' },
    ] as unknown as PortableText;
    const html = renderPortableHtml(evil);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('onmouseover="'); // id attr cannot break out
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  test("renders the full allowlist incl. nocookie youtube, table, task", () => {
    const html = renderPortableHtml([...memberDoc, ...lessonDoc]);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain(
      '<a href="https://example.com/x" target="_blank" ' +
      'rel="noopener noreferrer nofollow"><em>link</em></a>');
    expect(html).toContain('<span class="mention-chip" data-mention-kind="member" ' +
      'data-mention-id="henry">@henry</span>');
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(html).toContain("<ul><li>one<ul><li>nested</li></ul></li></ul>");
    expect(html).toContain(`data-media-kind="image"`); expect(html).toContain(`src="${MEDIA}"`);
    expect(html).toContain("<iframe");
    expect(html).not.toContain("data-media-facade");
    expect(html).toContain("<h2>Title</h2>");
    expect(html).toContain('<ul class="pt-task-list">');
    expect(html).toContain('<input type="checkbox" disabled checked> done');
    expect(html).toContain('<pre><code class="language-ts">const x = 1;</code></pre>');
    expect(html).toContain("<hr>");
    expect(html).toContain("<table><tbody><tr><th>A</th><th>B</th></tr>");
    expect(html).toContain('<a href="/community/sdq">home</a>');
    expect(html).toContain('class="mention-chip" data-mention-kind="lesson"');
    expect(html).toContain(">Lesson One</a>");
  });

  test("relative and mailto links get no target/rel", () => {
    const html = renderPortableHtml([{ _type: "block", _key: "a",
      style: "normal",
      markDefs: [{ _type: "link", _key: "l", href: "mailto:a@example.com" }],
      children: [{ _type: "span", _key: "s", text: "mail", marks: ["l"] }] }]);
    expect(html).toBe('<p><a href="mailto:a@example.com">mail</a></p>');
  });
});

describe("truncatePortable", () => {
  test("cuts at word boundary, drops later blocks and embeds", () => {
    const pt: PortableText = [
      { _type: "block", _key: "a", style: "normal", markDefs: [],
        children: [{ _type: "span", _key: "s1",
          text: "alpha beta gamma delta epsilon", marks: [] }] },
      { _type: "image", _key: "i", src: MEDIA },
      { _type: "block", _key: "b", style: "normal", markDefs: [],
        children: [{ _type: "span", _key: "s2", text: "secret tail", marks: [] }] },
    ];
    const out = truncatePortable(pt, 12);
    expect(out).toHaveLength(1);
    expect((out[0] as any).children[0].text).toBe("alpha beta…");
    expect(validatePortableText(out, "member").ok).toBe(true);
    // input untouched
    expect((pt[0] as any).children[0].text).toContain("epsilon");
  });

  test("within budget returns everything; zero budget returns []", () => {
    expect(truncatePortable(memberDoc, 100_000)).toEqual(memberDoc);
    expect(truncatePortable(memberDoc, 0)).toEqual([]);
  });

  test("table truncation keeps shape, blanks later cells", () => {
    const out = truncatePortable(lessonDoc, 8);
    const table = out.find((b) => b._type === "table") as any;
    if (table) {
      expect(table.rows[0].cells).toHaveLength(2);
      expect(validatePortableText(out, "lesson").ok).toBe(true);
    }
    expect(portableToPlain(out).length).toBeLessThan(60);
  });
});
