// Manage PAGE viewer gate (identity cleanup 2026-12-19): Manage is
// Better Auth viewer only; role from membership. An EmDash CMS
// session alone is NOT a community sign-in and opens no Manage
// rights. No link hint, no ceremony: a non-staff member is simply
// refused. Capability table decides; classroom stays Editor 40
// (no raw role threshold may appear in the page).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolveViewer, viewerUser } from "../../../src/lib/identity";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const page = src("src/pages/community/[slug]/manage.astro");
const dataDoor = src("src/pages/api/community/manage/[route].ts");
const pageContext = src("plugins/community/src/page-context.ts");

describe("manage page viewer gate (Better Auth only)", () => {
  test("viewer only, no locals.user fallback", () => {
    // Kontrak E: viewerUser runs inside the one page ritual.
    expect(pageContext).toContain("viewerUser(locals)");
    expect(page).not.toContain("Astro.locals.user");
  });

  test("page precedence matches the Manage data door precedence", () => {
    // Both doors derive the actor via the same viewerUser.
    expect(dataDoor).toContain("viewerUser(locals");
  });

  test("EmDash session alone resolves no community viewer", async () => {
    // Behaviour, not source locks: with no Better Auth session the
    // viewer is null even when an EmDash CMS user is present, at
    // any CMS role. (BA session -> membership role resolution is
    // covered in identity-clean.test.ts.)
    const req = new Request("https://shop.example/community/sdq/manage");
    for (const role of [10, 30, 50]) {
      expect(await resolveViewer(req, {
        user: { id: "emdash-1", email: "s@example.com", name: "S", role },
      })).toBeNull();
    }
    expect(await resolveViewer(req, {})).toBeNull();
    // viewerUser never mixes the EmDash session's fields into the
    // member viewer (mismatch = member identity only), and an
    // EmDash-only locals shape yields no community user at all.
    expect(viewerUser({
      viewer: { personId: "p1", email: null, name: null, avatarUrl: null, member: null, staff: null, effectiveRole: 20 } as never,
      user: { id: "legacy", email: "l@example.com", name: "L", role: 50, avatarUrl: "https://x.test/a.png" },
    })).toEqual({
      id: "p1", email: "", name: "", role: 20, avatarUrl: null,
    });
    expect(viewerUser({
      user: { id: "legacy", email: "l@example.com", name: "L", role: 50 },
    })).toBeNull();
  });

  test("anon and non-moderator redirects unchanged", () => {
    // Same targets, now ritual options (requireUser + guard).
    expect(page).toContain(
      "requireUser: `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/manage`)}`",
    );
    expect(page).toContain("`${COMMUNITY_PATH}?notice=manage-staff`");
  });

  test("no link hint/ceremony: non-staff member is simply refused", () => {
    expect(page).not.toContain("hasUnlinkedTeamIdentity");
    expect(page).not.toContain("linkHint");
    expect(page).not.toContain("Your team access is not linked yet");
    expect(page).not.toContain("Link my team access");
    // Refusal target is the plain manage-staff notice.
    expect(page).toContain("`${COMMUNITY_PATH}?notice=manage-staff`");
  });

  test("capability gate reads the membership identity", () => {
    expect(page).toContain("actorContext(user.id, user.role ?? 0)");
    // Layout role prop is the same membership effectiveRole.
    expect(page).toContain("role={user.role ?? 0}");
    // No second rights system in the page: no raw role thresholds,
    // classroom Editor 40 stays in the capability table / routes.
    expect(page).not.toMatch(/role\s*>=\s*\d/);
    expect(page).not.toMatch(/effectiveRole\s*>=\s*\d/);
  });
});
