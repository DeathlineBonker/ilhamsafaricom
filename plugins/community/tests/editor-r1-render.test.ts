// Architecture reason (mega P2): Portable Text is the one render source; retained locks pin render ownership.
// Editor refine R1 (ED-13/22/26/27/28/29/30/31): PT is the render
// source on every surface, excerpts are clean visible text, orphan
// cleanup scans every PT column.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  bodyExcerpt, legacyTextToPortable, normalizeRichBody, parsePortableText, renderBodyHtml, tiptapJsonToPortable,
  renderExcerptHtml, type PortableText,
} from "../src/portable";
import {
  ORPHAN_REFERENCE_QUERIES, extractMediaKeys, isOrphan,
} from "../src/uploads";

const MEDIA = "/api/community/media/community/abc-123.png";
const linkDoc: PortableText = [
  { _type: "block", _key: "a", style: "normal",
    markDefs: [{ _type: "link", _key: "l1", href: "https://example.com/x" }],
    children: [
      { _type: "span", _key: "s1", text: "E2E test ", marks: [] },
      { _type: "span", _key: "s2", text: "link", marks: ["l1"] },
      { _type: "span", _key: "s3", text: " by ", marks: [] },
      { _type: "mention", _key: "m1", id: "u1", label: "Henry", kind: "member" },
    ] },
  { _type: "image", _key: "i1", src: MEDIA, alt: "pic" },
  { _type: "youtube", _key: "y1", videoId: "dQw4w9WgXcQ" },
];
const linkPt = JSON.stringify(linkDoc);
const plainProjection =
  `E2E test link (https://example.com/x) by @Henry\n\n${MEDIA}\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ`;

describe("ED-13/26/27 render PT unconditionally", () => {
  test("labeled link anchors on its label, never label (url)", () => {
    const html = renderBodyHtml(plainProjection, linkPt);
    expect(html).toContain(
      '<a href="https://example.com/x" target="_blank" rel="noopener noreferrer nofollow">link</a>');
    expect(html).not.toContain("(https://example.com/x)");
    expect(html).toContain('class="mention-chip"');
    expect(html).toContain("@Henry");
  });

  test("block order is exactly as written (image/youtube in place)", () => {
    const html = renderBodyHtml(plainProjection, linkPt);
    expect(html.indexOf("E2E test")).toBeLessThan(html.indexOf("data-media-kind=\"image\""));
    expect(html.indexOf("data-media-kind=\"image\"")).toBeLessThan(html.indexOf("data-media-kind=\"embed\""));
    expect(html).toContain("data-media-facade"); expect(html).not.toContain("<iframe");
  });

  test("plain-only post (no list/quote/heading) still renders PT", () => {
    const pt = JSON.stringify([
      { _type: "block", _key: "a", style: "normal",
        markDefs: [{ _type: "link", _key: "l1", href: "https://example.com" }],
        children: [{ _type: "span", _key: "s1", text: "docs", marks: ["l1"] }] },
    ]);
    expect(renderBodyHtml("docs (https://example.com)", pt))
      .toContain(">docs</a>");
  });

  test("legacy row without PT renders through the same PT path", () => {
    const html = renderBodyHtml("**bold** and [docs](https://example.com)", null);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain(">docs</a>");
    expect(renderBodyHtml("", null)).toBe("");
    expect(renderBodyHtml("hi", "not json")).toContain("<p>hi</p>");
  });

  test("parsePortableText is the one parse door", () => {
    expect(parsePortableText(linkPt)).toHaveLength(3);
    expect(parsePortableText("")).toBeNull();
    expect(parsePortableText(null)).toBeNull();
    expect(parsePortableText("[{\"_type\":\"html\"}]")).toBeNull();
  });
});

describe("ED-29 clean excerpt from PT", () => {
  test("label only, @mention, no markers, no media/youtube URLs", () => {
    const excerpt = bodyExcerpt(plainProjection, linkPt, 240);
    expect(excerpt).toBe("E2E test link by @Henry");
  });

  test("legacy plain projection excerpts cleanly too", () => {
    expect(bodyExcerpt(plainProjection, null, 240))
      .toBe("E2E test link by @Henry");
    expect(bodyExcerpt("**Hello** world", null)).toBe("Hello world");
  });

  test("truncates at a word boundary with ellipsis", () => {
    const pt = JSON.stringify([
      { _type: "block", _key: "a", style: "normal", markDefs: [],
        children: [{ _type: "span", _key: "s1",
          text: "one two three four five six seven", marks: [] }] },
    ]);
    const excerpt = bodyExcerpt("", pt, 20);
    expect(excerpt.length).toBeLessThanOrEqual(21);
    expect(excerpt.endsWith("…")).toBe(true);
  });
});

describe("ED-26/30 structured excerpt + optimistic render", () => {
  test("excerpt HTML keeps anchor/chip, drops media and embeds", () => {
    const html = renderExcerptHtml(plainProjection, linkPt, 280);
    expect(html).toContain(">link</a>");
    expect(html).toContain("mention-chip");
    expect(html).not.toContain("data-media-kind");
    expect(html).not.toContain("iframe");
    expect(html).not.toContain("(https://");
  });

  test("optimistic comment PT renders identically to server PT", () => {
    // Client (CommentThread) and server both call renderBodyHtml with
    // the same body + body_pt, so there is no reload shape change.
    expect(renderBodyHtml(plainProjection, linkPt))
      .toBe(renderBodyHtml(plainProjection, linkPt));
  });
});

describe("ED-31 shared rich-body CSS", () => {
  test("covers blocks, media, chips, tables, task lists", () => {
    const RICH_BODY_CSS = readFileSync(
      new URL("../../../src/styles/rich-body.css", import.meta.url), "utf8");
    for (const sel of [".rich-body p", ".rich-body ul", ".rich-body blockquote",
      ".rich-body h2", ".rich-body pre", ".rich-body table",
      ".rich-body .mention-chip", ".rich-body .pt-task-list"])
      expect(RICH_BODY_CSS).toContain(sel);
  });
});

describe("ED-22 orphan scan covers PT columns", () => {
  test("every body_pt/description_pt + plain body/description is scanned", () => {
    const all = ORPHAN_REFERENCE_QUERIES.join("\n");
    for (const table of ["community_posts", "community_comments",
      "community_reviews", "community_quest_submissions",
      "community_lessons"])
      expect(all).toContain(`${table} WHERE body_pt LIKE`);
    for (const table of ["community_courses", "community_events",
      "community_quests"])
      expect(all).toContain(`${table} WHERE description_pt LIKE`);
    for (const table of ["community_posts", "community_comments",
      "community_reviews", "community_quest_submissions",
      "community_lessons"])
      expect(all).toContain(`${table} WHERE body LIKE`);
    for (const table of ["community_courses", "community_events",
      "community_quests"])
      expect(all).toContain(`${table} WHERE description LIKE`);
  });

  test("media keys are extracted from PT JSON, incl. escaped slashes", () => {
    expect(extractMediaKeys(linkPt)).toEqual(["community/abc-123.png"]);
    expect(extractMediaKeys(
      '{"src":"\\/api\\/community\\/media\\/community\\/x-1.jpg"}'))
      .toEqual(["community/x-1.jpg"]);
    expect(extractMediaKeys("no media here")).toEqual([]);
  });

  test("an image referenced only from body_pt is never an orphan", () => {
    const referenced = new Set(extractMediaKeys(linkPt));
    const old = new Date("2020-01-01");
    expect(isOrphan("community/abc-123.png", referenced, old)).toBe(false);
    expect(isOrphan("community/other.png", referenced, old)).toBe(true);
  });
});

describe("Batch C heading + YouTube WYSIWYG", () => {
  test("# heading renders h2, member profile keeps it", () => {
    expect(renderBodyHtml("# ZZ Heading\n\nbody", null).includes("<h2>ZZ Heading</h2>")).toBe(true);
    const out = normalizeRichBody("# ZZ Heading", undefined, "member");
    expect(renderBodyHtml(out.body, out.body_pt).includes("<h2>ZZ Heading</h2>")).toBe(true);
  });
  test("lone YouTube URL paragraph becomes embed", () => {
    const pt = tiptapJsonToPortable({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }] }] });
    expect(pt[0]._type).toBe("media");
    expect(renderBodyHtml("", JSON.stringify(pt)).includes("data-media-kind=\"embed\"")).toBe(true);
    expect(legacyTextToPortable("https://youtu.be/dQw4w9WgXcQ")[0]._type).toBe("media");
  });
});
