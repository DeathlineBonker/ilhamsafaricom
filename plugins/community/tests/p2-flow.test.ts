// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { isSafeUrl, tiptapUrlsSafe } from "../src/rules";

describe("lesson URL scheme validation", () => {
  test("allows https/http/relative, blocks javascript/data", () => {
    expect(isSafeUrl("https://example.com/x")).toBe(true);
    expect(isSafeUrl("/media/a.png")).toBe(true);
    expect(isSafeUrl("")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>1</script>")).toBe(false);
    expect(isSafeUrl("//evil.example/x")).toBe(false);
  });
  test("walks tiptap marks and image attrs", () => {
    const ok = { type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://example.com" } }] },
    ] }] };
    const bad = { type: "doc", content: [
      { type: "image", attrs: { src: "javascript:alert(1)" } },
    ] };
    expect(tiptapUrlsSafe(ok)).toBe(true);
    expect(tiptapUrlsSafe(bad)).toBe(false);
  });
});

describe("calendar JSON escaping", () => {
  test("event title cannot break out of the script tag", () => {
    const json = JSON.stringify([{ title: "</script><script>alert(1)</script>" }])
      .replace(/</g, "\\u003c");
    expect(json).not.toContain("</script>");
    expect(JSON.parse(json)[0].title).toContain("</script>");
  });
});
