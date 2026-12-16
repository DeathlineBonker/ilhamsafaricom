// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { annotateMentionLocks, collectMentions, parseInternalUrl, validMentionAttrs } from "../src/mention";
import { isSafeUrl, tiptapUrlsSafe } from "../src/rules";
import { canSetGate, canViewGates } from "../src/admin-team";

describe("mention", () => {
  test("parse internal urls", () => {
    expect(parseInternalUrl("/community/sdq/classroom/c1?lesson=l1")).toEqual({ kind: "lesson", id: "l1", courseId: "c1" });
    expect(parseInternalUrl("https://dev.ilhamsafari.com/community/sdq/classroom/c1?module=m1")?.kind).toBe("module");
    expect(parseInternalUrl("/community/sdq/feed/p1")?.kind).toBe("post");
    expect(parseInternalUrl("https://example.com/community/sdq/classroom/c1")?.kind).toBe("course");
    expect(parseInternalUrl("https://example.com/other")).toBeNull();
    expect(parseInternalUrl("javascript:alert(1)")).toBeNull();
  });
  test("attrs validation rejects external/unsafe href", () => {
    expect(validMentionAttrs({ kind: "lesson", id: "l1", title: "L", href: "/community/sdq/classroom/c1?lesson=l1" })).toBe(true);
    expect(validMentionAttrs({ kind: "lesson", id: "l1", title: "L", href: "https://evil.example" })).toBe(false);
    expect(validMentionAttrs({ kind: "lesson", id: "l1", title: "L", href: "javascript:alert(1)" })).toBe(false);
  });
  test("collect + annotate locks round-trip, no body leak", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [
      { type: "resourceMention", attrs: { kind: "lesson", id: "l1", title: "Secret", href: "/community/sdq/classroom/c1?lesson=l1" } },
    ] }] };
    expect(collectMentions(doc)).toHaveLength(1);
    const out: any = annotateMentionLocks(doc, new Set(["lesson:l1"]));
    expect(out.content[0].content[0].attrs.locked).toBe(true);
    expect((doc as any).content[0].content[0].attrs.locked).toBeUndefined();
  });
  test("hyperlink url validation + search permission", () => {
    expect(isSafeUrl("https://example.com")).toBe(true);
    expect(isSafeUrl("/community/sdq")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(tiptapUrlsSafe({ type: "resourceMention", attrs: { href: "/community/sdq/classroom/c1" } })).toBe(true);
    const staff = { userId: "u", role: 20, isOwner: false, moderatorCategories: [] };
    expect(canSetGate(staff)).toBe(false);
    expect(canViewGates(staff)).toBe(true);
  });
});
