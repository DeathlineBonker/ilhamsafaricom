// Identity snapshot guards (cleanup 2026-12-19): behavior first
// (one formula, membership role mapping, no placeholder person —
// the Better Auth id IS the person id for a new member), then the
// source allowlist that keeps community surfaces off locals.user.
// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROLE_NUMBER, isActiveMember, membershipRoleOf } from "../src/identity";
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
    expect(isActiveMember(null, 40)).toBe(true); // membership editor role
    expect(isActiveMember(null, 10)).toBe(false); // non-member
    expect(isActiveMember("left", 10)).toBe(false);
    expect(isActiveMember("banned", 10)).toBe(false);
    expect(isActiveMember(null, 0)).toBe(false); // anon
    expect(isActiveMember(null, null)).toBe(false); // no membership role
  });
});

describe("membership role is the community role", () => {
  test("role names map to role numbers; junk falls back to member", () => {
    expect(ROLE_NUMBER).toEqual({ member: 10, moderator: 20, editor: 40 });
    expect(membershipRoleOf("admin")).toBe("member"); // migrated to editor in DB v51
    expect(membershipRoleOf("editor")).toBe("editor");
    expect(membershipRoleOf("moderator")).toBe("moderator");
    expect(membershipRoleOf("member")).toBe("member");
    expect(membershipRoleOf("owner")).toBe("member"); // owner is owner_user_id, not a role
    expect(membershipRoleOf(null)).toBe("member");
    expect(membershipRoleOf(50)).toBe("member");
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
    expect(mw).toContain("const signedIn = !!viewer;");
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
