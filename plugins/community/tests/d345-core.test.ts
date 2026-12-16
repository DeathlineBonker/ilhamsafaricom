// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { escapeDepth, pushEscape } from "../src/escape-stack";
import {
  draftKey, loadJsonDraft, pruneDrafts, saveJsonDraft, type DraftStorage,
} from "../src/editor-drafts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const src = (p: string) => read(`../../../${p}`);

describe("D3 escape stack one owner", () => {
  test("register/unregister keeps depth; layers stack in order", () => {
    const base = escapeDepth();
    const popA = pushEscape(() => {});
    const popB = pushEscape(() => {});
    expect(escapeDepth()).toBe(base + 2);
    popB(); popB(); // idempotent
    expect(escapeDepth()).toBe(base + 1);
    popA();
    expect(escapeDepth()).toBe(base);
  });
  test("menus/dialogs register instead of own keydown listeners", () => {
    for (const p of [
      "plugins/community/src/postcard-actions.ts",
      "plugins/community/src/confirm-dialog.ts",
      "plugins/community/src/admin/ui.tsx",
      "src/components/community/PostModal.astro",
      "src/components/community/ShareButton.astro",
      "src/layouts/CommunityLayout.astro",
    ]) expect(src(p)).toContain("pushEscape");
    expect(src("plugins/community/src/admin/ui.tsx"))
      .not.toContain(".cm-dialog-backdrop, .cm-menu");
  });
});

describe("D4 primitive adoption (exact-match surfaces)", () => {
  test("cm-card/cm-pill/cm-input adopted, local skins deleted", () => {
    expect(src("src/pages/community/[slug]/about.astro")).toContain('class="cm-card about-card"');
    expect(src("src/pages/community/[slug]/members.astro")).toContain('class="cm-card"');
    expect(src("src/pages/community/[slug]/members.astro")).toContain('class="cm-input"');
    expect(src("src/pages/community/[slug]/leaderboard.astro")).toContain("card cm-card");
    const index = src("src/pages/community/[slug]/index.astro");
    expect(index).toContain('"cm-pill"');
    expect(index).toContain('"cm-pill--active"');
    expect(index).not.toContain(".pill--active");
  });
});

describe("D5 optimistic helper + card/modal sync", () => {
  test("one helper used by card and modal like/pin", () => {
    const actions = src("plugins/community/src/postcard-actions.ts");
    expect(actions).toContain("export async function runOptimistic");
    expect(actions).toContain("export function syncPostLike");
    expect(actions).toContain("export function syncPostPin");
    const modal = src("src/components/community/PostModal.astro");
    expect(modal).toContain("runOptimistic");
    expect(modal).toContain("syncPostLike");
    expect(modal).toContain("syncPostPin");
  });
});

function fakeStorage(seed: Record<string, string> = {}): DraftStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

describe("D5 draft envelope bound to account", () => {
  test("lesson json payload round-trips in the shared envelope", () => {
    const s = fakeStorage();
    const key = draftKey({ accountId: "user-1", surface: "lesson", contentId: "l1", field: "body" });
    const json = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
    saveJsonDraft(s, key, json, 1_000_000);
    expect(loadJsonDraft(s, key, 1_000_000)).toBe(json);
    // Different account = different key, never restored across accounts.
    const other = draftKey({ accountId: "user-2", surface: "lesson", contentId: "l1", field: "body" });
    expect(other).not.toBe(key);
    expect(loadJsonDraft(s, other, 1_000_000)).toBeNull();
  });
  test("prune keeps valid lesson drafts, deletes unbound admin drafts", () => {
    const now = 2_000_000;
    const good = draftKey({ accountId: "user-1", surface: "lesson", contentId: "l1", field: "body" });
    const s = fakeStorage({
      "sdq-draft:v2:admin:lesson:l1:body":
        JSON.stringify({ v: 2, savedAt: now, json: "x".repeat(40) }),
    });
    saveJsonDraft(s, good, "y".repeat(40), now);
    pruneDrafts(s, now);
    expect(s.map.has("sdq-draft:v2:admin:lesson:l1:body")).toBe(false);
    expect(s.map.has(good)).toBe(true);
  });
  test("LessonEditor never keys drafts to shared admin bucket", () => {
    const lesson = src("plugins/community/src/LessonEditor.tsx");
    expect(lesson).not.toContain('accountId: "admin"');
    expect(lesson).toContain("data-editor-account");
    expect(lesson).toContain("saveJsonDraft");
    expect(lesson).toContain("loadJsonDraft");
  });
});
