// Tahap 4 §3.2: Manage PAGE viewer gate. manage.astro must resolve
// identity the same way the Manage data door already does —
// Astro.locals.viewer (personId + effectiveRole from the Tahap 3
// identity bridge) wins, legacy locals.user (EmDash session) is the
// fallback while the Better Auth flag is dark. Flag-dark the
// middleware viewer IS the legacy identity, so the page gate must
// stay behavior-identical: same anon redirect, same moderator gate,
// same membership doors, same avatar sync. Rights unchanged —
// capability table decides, classroom stays Editor 40 (no raw role
// threshold may appear in the page).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const page = src("src/pages/community/[slug]/manage.astro");
const dataDoor = src("src/pages/api/community/manage/[route].ts");
const identity = src("src/lib/identity.ts");
const middleware = src("src/middleware.ts");

describe("manage page viewer gate (Tahap 4 §3.2)", () => {
  test("viewer wins, legacy locals.user is the fallback", () => {
    expect(page).toContain("const viewer = Astro.locals.viewer;");
    expect(page).toContain("const legacy = Astro.locals.user;");
    // Viewer branch: personId is the identity, effectiveRole the role.
    expect(page).toContain("const user = viewer?.personId");
    expect(page).toContain("id: viewer.personId,");
    expect(page).toContain("role: viewer.effectiveRole ?? 0,");
    // Fallback branch is the untouched legacy user.
    expect(page).toContain(": legacy;");
    // The old EmDash-only gate is dead: locals.user is read once, as
    // the named fallback, never directly as the gate identity.
    expect(page).not.toContain("const user = Astro.locals.user;");
    expect(page.match(/Astro\.locals\.user/g)).toHaveLength(1);
  });

  test("page precedence matches the Manage data door precedence", () => {
    // Both doors: viewer?.personId first, legacy id/role fallback.
    expect(dataDoor).toContain("viewer?.personId");
    expect(dataDoor).toContain("{ id: viewer.personId, role: viewer.effectiveRole ?? 0");
    expect(page.indexOf("viewer?.personId")).toBeLessThan(page.indexOf(": legacy;"));
  });

  test("flag-dark identity is the legacy identity (behavior identical)", () => {
    // Middleware fills locals.viewer on page requests; resolveViewer
    // skips the Better Auth lookup while the flag is off and returns
    // legacyViewer: personId = EmDash id, effectiveRole = EmDash role.
    expect(middleware).toContain("resolveViewer(");
    expect(identity).toContain("if (!flagOn) return emdashUser ? legacyViewer(emdashUser) : null;");
    expect(identity).toContain("personId: user.id,");
    expect(identity).toContain("effectiveRole: role,");
    // legacyViewer drops the provider avatar (avatarUrl: null); the
    // page must keep the legacy avatar fields or syncMemberProfile
    // would stop syncing the Google photo on Manage visits.
    expect(page).toContain("...legacy,");
    expect(page).toContain("avatarUrl: viewer.avatarUrl ?? legacy?.avatarUrl,");
    expect(page).toContain("email: viewer.email || legacy?.email,");
    expect(page).toContain("name: viewer.name || legacy?.name,");
  });

  test("anon and non-moderator redirects unchanged", () => {
    expect(page).toContain(
      "if (!user) return Astro.redirect(`${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/manage`)}`);",
    );
    expect(page).toContain(
      "if (!actor || !isModeratorActor(actor)) return Astro.redirect(`${COMMUNITY_PATH}?notice=manage-staff`);",
    );
  });

  test("capability gate + membership doors read the unified identity", () => {
    expect(page).toContain("actorContext(user.id, user.role ?? 0)");
    expect(page).toContain("membershipGate(community.id, user.id)");
    expect(page).toContain("syncMemberProfile(community.id, user, gate)");
    expect(page).toContain("claimOwnerIfUnset(community.id, user, gate)");
    expect(page).toContain("joinCommunity(community.id, user, {}, gate)");
    // Layout role prop is the same unified role (effectiveRole when
    // the viewer resolved, EmDash role flag-dark).
    expect(page).toContain("role={user.role ?? 0}");
    // No second rights system in the page: no raw role thresholds,
    // classroom Editor 40 stays in the capability table / routes.
    expect(page).not.toMatch(/role\s*>=\s*\d/);
    expect(page).not.toMatch(/effectiveRole\s*>=\s*\d/);
  });
});
