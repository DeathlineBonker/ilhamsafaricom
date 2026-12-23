// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  filterSlashCommands, menuMaxHeight, normalizeUrl, splitUrlPunctuation,
  validateInsertUrl,
} from "../src/wysiwyg";
import {
  collectMemberMentions, resolveMentionsInPortable,
} from "../src/member-mentions";
import { renderPortableHtml, type PortableText } from "../src/portable";
import { evaluateAutoMod, DEFAULT_AUTOMOD } from "../src/automod";
import { sandboxVerdict } from "../src/rules";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("R2 slash menu (ED-07/ED-08)", () => {
  test("member profile: insert/format/blocks, code yes, heading no (D3/D4)", () => {
    const ids = filterSlashCommands("", false).map((c) => c.id);
    expect(ids).toContain("media");
    expect(ids).toContain("video");
    expect(ids).not.toContain("image");
    expect(ids).not.toContain("youtube");
    expect(ids).toContain("mention");
    expect(ids).toContain("code");
    expect(ids).not.toContain("heading2");
    expect(ids).not.toContain("codeBlock");
    expect(ids).not.toContain("divider");
  });
  test("admin profile adds heading2/3, code block, divider", () => {
    const ids = filterSlashCommands("", true).map((c) => c.id);
    expect(ids).toContain("heading2");
    expect(ids).toContain("heading3");
    expect(ids).toContain("codeBlock");
    expect(ids).toContain("divider");
  });
  test("Indonesian keywords find commands", () => {
    expect(filterSlashCommands("gambar", false)[0]?.id).toBe("media");
    expect(filterSlashCommands("foto", false)[0]?.id).toBe("media");
    expect(filterSlashCommands("video", false)[0]?.id).toBe("video");
    expect(filterSlashCommands("tautan", false)[0]?.id).toBe("link");
    expect(filterSlashCommands("anggota", false)[0]?.id).toBe("mention");
    expect(filterSlashCommands("kutipan", false)[0]?.id).toBe("quote");
    expect(filterSlashCommands("zzz", false)).toEqual([]);
  });
  test("groups are Insert / Format / Blocks", () => {
    const groups = [...new Set(filterSlashCommands("", true).map((c) => c.group))];
    expect(groups).toEqual(["Insert", "Format", "Blocks"]);
  });
});

describe("R2 insert validation + autolink (ED-11/ED-15)", () => {
  test("invalid URLs produce an inline error, never silent text", () => {
    expect(validateInsertUrl("link", "javascript:alert(1)").ok).toBe(false);
    expect(validateInsertUrl("link", "").ok).toBe(false);
    expect(validateInsertUrl("video", "https://example.com/x").ok).toBe(false);
    expect(validateInsertUrl("media", "https://example.com/page.png").ok).toBe(false);
  });
  test("bare domains and internal paths normalize", () => {
    expect(normalizeUrl("example.com/x")).toBe("https://example.com/x");
    expect(normalizeUrl("/community/sdq/feed/abc")).toBe("/community/sdq/feed/abc");
    expect(normalizeUrl("//evil.example")).toBeNull();
    expect(validateInsertUrl("video", "youtu.be/dQw4w9WgXcQ")).toEqual({
      ok: true, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
  });
  test("trailing punctuation is not swallowed by autolink", () => {
    expect(splitUrlPunctuation("https://example.com/a."))
      .toEqual({ url: "https://example.com/a", trail: "." });
    expect(splitUrlPunctuation("https://example.com/a),"))
      .toEqual({ url: "https://example.com/a", trail: ")," });
    expect(splitUrlPunctuation("https://example.com/a_(b)"))
      .toEqual({ url: "https://example.com/a_(b)", trail: "" });
  });
});

const mentionDoc: PortableText = [
  { _type: "block", _key: "a", style: "normal", markDefs: [], children: [
    { _type: "span", _key: "s1", text: "Halo ", marks: [] },
    { _type: "mention", _key: "m1", id: "user-1", label: "Nama Lama", kind: "member" },
    { _type: "span", _key: "s2", text: " dan ", marks: [] },
    { _type: "mention", _key: "m2", id: "forged", label: "Palsu", kind: "member" },
    { _type: "span", _key: "s3", text: " ", marks: [] },
    { _type: "mention", _key: "m3", id: "user-1", label: "Nama Lama", kind: "member" },
    { _type: "span", _key: "s4", text: " ", marks: [] },
    { _type: "mention", _key: "m4", id: "lesson-1", label: "Lesson",
      kind: "lesson", href: "/community/sdq/classroom/c1?lesson=lesson-1" },
  ] },
];

describe("R3 mention validation (ED-19/ED-20/ED-21)", () => {
  test("valid id relabels to current name + profile href; forged id downgrades to text", () => {
    const out = resolveMentionsInPortable(
      mentionDoc, new Map([["user-1", "Nama Baru"]]));
    expect(out.memberIds).toEqual(["user-1"]);
    expect(out.mentionCount).toBe(2);
    expect(out.changed).toBe(true);
    const children = (out.pt[0] as Extract<PortableText[number], { _type: "block" }>).children;
    expect(children[1]).toMatchObject({
      _type: "mention", id: "user-1", label: "Nama Baru",
      href: "/community/sdq/members#member-user-1",
    });
    expect(children[3]).toMatchObject({ _type: "span", text: "@Palsu" });
    // Resource mentions are untouched.
    expect(children[7]).toMatchObject({ _type: "mention", kind: "lesson" });
  });
  test("collect counts member mentions only", () => {
    expect(collectMemberMentions(mentionDoc).map((m) => m.id))
      .toEqual(["user-1", "forged", "user-1"]);
  });
  test("render chip uses live name; departed member renders plain text", () => {
    const live = renderPortableHtml(mentionDoc, {
      mentionNames: new Map([["user-1", "Nama Baru"], ["forged", null]]),
    });
    expect(live).toContain("@Nama Baru");
    expect(live).toContain("@Palsu");
    expect(live).not.toContain('data-mention-id="forged"');
    expect(live).toContain('class="mention-chip"');
  });
  test("automod + sandbox count validated PT mentions, not @text", () => {
    const config = { ...DEFAULT_AUTOMOD, mentionLimit: 2 };
    // @text in the body would trip the regex; validated count 0 does not.
    expect(evaluateAutoMod("@a @b @c @d", config, { mentionCount: 0 }).hold).toBe(false);
    expect(evaluateAutoMod("halo", config, { mentionCount: 3 }).hold).toBe(true);
    expect(sandboxVerdict({ text: "@a @b @c", links: 0, trusted: false,
      level: 1, role: 10, mentions: 1 }).hold).toBe(false);
    expect(sandboxVerdict({ text: "halo", links: 0, trusted: false,
      level: 1, role: 10, mentions: 3 }).hold).toBe(true);
  });
});

describe("R2/R3 wiring (source contract)", () => {
  test("modal 960px, mobile sheet, sticky head/footer, draft + title count", () => {
    const feed = src("src/pages/community/[slug]/index.astro");
    expect(feed).toContain("width: min(960px, calc(100vw - 32px))");
    expect(feed).toContain('class="composer-dialog cm-work"');
    expect(feed).toContain("position: sticky; top: 0");
    expect(feed).toContain("position: sticky; bottom: 0");
    expect(feed).toContain('id="composer-draft"');
    expect(feed).toContain('id="composer-title-count"');
    expect(feed).toContain('e.key === "Enter"'); // Cmd/Ctrl+Enter post
    expect(feed).not.toContain("data-media=");
  });
  test("editor: suggestion menus, bubble, listbox ARIA, slash only, no +/? buttons", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    expect(wys).toContain('char: "/"');
    expect(wys).toContain('char: "@"');
    expect(wys).toContain("BubbleMenu.configure");
    expect(wys).toContain('role", "listbox"');
    expect(wys).toContain("aria-activedescendant");
    expect(wys).toContain("No results");
    expect(wys).not.toContain("plusBtn");
    expect(wys).not.toContain("helpBtn");
    expect(wys).toContain('action: "member-search"');
    expect(wys).toContain("Remove link");
  });
  test("member search endpoint: gated, public fields, search rate bucket", () => {
    const api = src("src/pages/api/community/feed.ts");
    expect(api).toContain('body.action === "member-search"');
    expect(api).toContain('"search"');
    const mm = src("plugins/community/src/member-mentions.ts");
    expect(mm).toContain("assertActiveMember(actor)");
    expect(mm).toContain("m.status = 'active'");
    expect(mm).toContain("MEMBER_SEARCH_LIMIT = 8");
    expect(mm).not.toContain("m.email");
  });
  test("mention notification only on published content", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed).toContain("resolveMemberMentions");
    expect(feed).toContain('status === "published" && rich.memberIds.length');
    expect(feed).toContain("notifyStoredMentions");
    const notif = src("plugins/community/src/notifications.ts");
    expect(notif).toContain('"mention"');
  });
});

describe("editor refine defects: alt panel + slash viewport", () => {
  test("menu max-height caps to viewport space, never floors past it", () => {
    expect(menuMaxHeight(500)).toBe(340);
    expect(menuMaxHeight(200)).toBe(200);
    // Near the bottom edge the old 160px floor overflowed.
    expect(menuMaxHeight(40)).toBe(40);
    expect(menuMaxHeight(0)).toBe(0);
    expect(menuMaxHeight(-5)).toBe(0);
    expect(menuMaxHeight(Number.NaN)).toBe(0);
  });
  test("slash/mention menus flip before shift/size", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    const mw = wys.slice(wys.indexOf("const floatingMiddleware"));
    expect(mw.indexOf("flip({ padding: 8 })")).toBeGreaterThan(-1);
    expect(mw.indexOf("flip({ padding: 8 })"))
      .toBeLessThan(mw.indexOf("shift({ padding: 8 })"));
    expect(mw).toContain("menuMaxHeight(availableHeight)");
    expect(wys).not.toContain("Math.max(160, Math.min(340, availableHeight))");
    // Kontrak G: lesson slash is the core menu (one flip owner);
    // the LessonEditor skin carries no menu positioning of its own.
    const lesson = src("plugins/community/src/LessonEditor.tsx");
    expect(lesson).not.toContain("flipUp");
  });
  test("slash menu flips on first open, not after painting clipped", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    // onStart items are empty until items() resolves; without the
    // seed the first position fits an empty menu below the cursor
    // and the full list paints clipped at the bottom edge.
    expect(wys).toContain('initialItems: filterSlashCommands("", profile.name, root.dataset.surface)');
    expect(filterSlashCommands("", false).length).toBeGreaterThan(0);
    // Batch C: member post surfaces offer headings, comment stays lean.
    const ids = (surface: string) => filterSlashCommands("", "member", surface).map((c) => c.id);
    expect(ids("composer")).toContain("heading2");
    expect(ids("post")).toContain("heading3");
    expect(ids("comment")).not.toContain("heading2");
    // Single padded flip: plugin default flip must not prepend an
    // unpadded one ahead of floatingMiddleware (slash + mention).
    expect(wys.match(/flip: false,/g)).toHaveLength(2);
  });
  test("alt/remove panel only for a selected image, hidden really hides", () => {
    const wys = src("plugins/community/src/wysiwyg.ts");
    // display:flex on .wys__alt would override the hidden attribute.
    expect(wys).toContain(".wys__alt[hidden]{display:none}");
    expect(wys).toContain("altPanel.hidden = !isImage");
    expect(wys).toContain('const isImage = editor.isActive("image")');
    // Refreshed on update/selection/content-replace, not selection only.
    expect(wys.match(/refreshAltPanel\(\)/g)?.length).toBeGreaterThanOrEqual(5);
    // Kontrak G: one alt panel (core) serves lesson too.
    const lesson = src("plugins/community/src/LessonEditor.tsx");
    expect(lesson).not.toContain("lesson-image-alt");
  });
});
