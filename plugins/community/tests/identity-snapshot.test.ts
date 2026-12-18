// Stage 2 identity snapshot guards: behavior first (one formula,
// placeholder writes nothing), then the source allowlist that keeps
// community surfaces off locals.user.
// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isActiveMember, isPlaceholderPersonId } from "../src/identity";
import { assertActiveMember, joinCommunity } from "../src/store";
import { memberSnapshot } from "../../../src/lib/identity";

const root = new URL("../../../", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(root, p), "utf8");
function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(join(root, rel)).isDirectory() ? walk(rel) : [rel];
  });
}

describe("one member-status formula, six states agree", () => {
  test("active / staff / non-member / left / banned / anon", () => {
    expect(isActiveMember("active", 10)).toBe(true); // BA-only member
    expect(isActiveMember(null, 40)).toBe(true); // staff-linked
    expect(isActiveMember(null, 10)).toBe(false); // non-member
    expect(isActiveMember("left", 10)).toBe(false);
    expect(isActiveMember("banned", 10)).toBe(false);
    expect(isActiveMember(null, 0)).toBe(false); // anon
    expect(isActiveMember(null, null)).toBe(false); // staff-unlinked member door
  });
});

describe("placeholder person writes nothing", () => {
  test("id recognition", () => {
    expect(isPlaceholderPersonId("better-auth:abc")).toBe(true);
    expect(isPlaceholderPersonId("01M9H7N03HMFZABZDZQGC1PE1V")).toBe(false);
    expect(isPlaceholderPersonId(null)).toBe(false);
  });
  test("assertActiveMember refuses before any DB write", async () => {
    await expect(
      assertActiveMember({ id: "better-auth:abc", role: 10 }),
    ).rejects.toThrow(/still being set up/);
  });
  test("joinCommunity never creates a placeholder membership", async () => {
    expect(
      await joinCommunity("sdq", { id: "better-auth:abc", role: 10 } as never),
    ).toBeNull();
  });
});

describe("community surfaces read the viewer, not locals.user", () => {
  test("no locals.user in community API, layouts, payment door", () => {
    const files = [
      ...walk("src/pages/api/community"),
      ...walk("src/layouts"),
      "src/pages/api/payment.ts",
    ].filter((f) => /\.(ts|astro)$/.test(f));
    for (const f of files) {
      const code = read(f).replace(/\/\/.*$/gm, "");
      expect(code, f).not.toContain("locals.user");
    }
  });
  test("scattered status formula is gone from pages/components", () => {
    const files = [...walk("src/pages/community"), ...walk("src/components")]
      .filter((f) => f.endsWith(".astro"));
    for (const f of files)
      expect(read(f), f).not.toContain('memberStatus === "active" ||');
  });
  test("upload + middleware decide from the viewer", () => {
    expect(read("src/pages/api/community/upload.ts")).toContain("viewerUser(locals");
    const mw = read("src/middleware.ts");
    expect(mw).toContain("loggedIn: signedIn");
    expect(mw).toContain("viewer?.effectiveRole ?? user?.role");
  });
  test("snapshot is the one composition door", () => {
    // Kontrak I: import binding, not a source string — removing the
    // export breaks this import. Pages consuming it: membership-split.
    expect(typeof memberSnapshot).toBe("function");
    const pages = walk("src/pages/community").filter((f) => f.endsWith(".astro"));
    for (const f of pages) {
      const code = read(f);
      if (code.includes("joinCommunity(community.id, user, {}, gate)"))
        throw new Error(`${f} still composes membership doors itself`);
    }
  });
});
