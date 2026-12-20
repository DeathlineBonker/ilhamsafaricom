// Architecture reason (mega P2): blog comments off, RichBody description single owner; retained locks pin that ownership.
// D7 (Henry 2026-12-16): blog comments off — discussion lives in the
// community only; community description is RichBody (TipTap/Portable
// Text) like every other description, plain text is its projection.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { updateInputSchema } from "../src/rules";
import { SURFACE_MAX_CHARS } from "../src/editor-profiles";
import { SCHEMA_VERSION } from "../src/schema";
import { ORPHAN_REFERENCE_QUERIES } from "../src/uploads";

const root = new URL("../../../", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(root, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(astro|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("D7 blog comments off, discussion in community", () => {
  test("no EmDash blog comment surface anywhere in site src", () => {
    const offenders = walk(join(root, "src"))
      .filter((p) => /emdash\/ui\/comments|<Comments[\s>]|<CommentForm[\s>]/.test(readFileSync(p, "utf8")))
      .map((p) => p.slice(root.length));
    expect(offenders).toEqual([]);
  });
  test("blog article points discussion to the community, both locales", () => {
    const article = read("src/components/PostArticle.astro");
    expect(article).toContain("COMMUNITY_PATH");
    expect(article).toContain("Join the discussion");
    expect(article).toContain("Ikut diskusi");
  });
});

describe("D7 community description RichBody", () => {
  test("schema v34 adds + backfills community.description_pt", () => {
    // Floor only: exact version is owned by schema.test.ts (mega P1).
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45);
    const schema = read("plugins/community/src/schema.ts");
    expect(schema).toContain('["community","description_pt"]');
    expect(schema).toContain('["community", "description", "description_pt", "admin"]');
  });
  test("update accepts rich description up to the surface cap", () => {
    expect(SURFACE_MAX_CHARS["community-description"]).toBe(2000);
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "x".repeat(2000), description_pt: "[]",
    });
    expect(parsed.description_pt).toBe("[]");
    expect(() => updateInputSchema.parse({
      name: "SDQ", description: "x".repeat(2001),
    })).toThrow();
  });
  test("one system: Manage edits via WysiwygField, About renders RichBody", () => {
    const settings = read("plugins/community/src/admin/SettingsTab.tsx");
    expect(settings).toContain('surface="community-description"');
    expect(settings).toContain("description_pt: descriptionPt");
    const about = read("src/pages/community/[slug]/about.astro");
    expect(about).toContain("<RichBody class=\"about\" body={community.description} pt={community.description_pt} />");
  });
  test("unrelated save does not flatten rich formatting", () => {
    const store = read("plugins/community/src/store.ts");
    expect(store).toContain("update.description_pt === undefined && update.description === before.description");
    expect(store).toContain('normalizeRichBody(update.description, update.description_pt, "admin")');
  });
  test("orphan cleanup scans community description_pt media", () => {
    expect(ORPHAN_REFERENCE_QUERIES.join("\n")).toContain("community");
    expect(ORPHAN_REFERENCE_QUERIES.some((q) =>
      q.includes("FROM community WHERE description_pt"))).toBe(true);
  });
});
