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
const pageContext = src("plugins/community/src/page-context.ts");

describe("manage page viewer gate (Tahap 4 §3.2)", () => {
  test("viewer wins, legacy locals.user is the fallback", () => {
    // Kontrak E: viewerUser runs inside the one page ritual.
    expect(page).toContain("communityPageContext(Astro.locals");
    expect(pageContext).toContain("viewerUser(locals)");
    expect(page).not.toContain("Astro.locals.user");
  });

  test("page precedence matches the Manage data door precedence", () => {
    // Both doors derive the actor via the same viewerUser.
    expect(dataDoor).toContain("viewerUser(locals");
    expect(pageContext).toContain("viewerUser(locals)");
  });

  test("flag-dark identity is the legacy identity (behavior identical)", () => {
    // Middleware fills locals.viewer on page requests; resolveViewer
    // skips the Better Auth lookup while the flag is off and returns
    // legacyViewer: personId = EmDash id, effectiveRole = EmDash role.
    expect(middleware).toContain("resolveViewer(");
    expect(identity).toContain("if (!flagOn) return emdashUser ? legacyViewer(emdashUser) : null;");
    expect(identity).toContain("personId: user.id,");
    expect(identity).toContain("effectiveRole: role,");
    // viewerUser keeps legacy email/name/avatar as fallback fields.
    expect(identity).toContain("avatarUrl: viewer.avatarUrl ?? locals?.user?.avatarUrl ?? null,");
  });

  test("anon and non-moderator redirects unchanged", () => {
    // Same targets, now ritual options (requireUser + guard).
    expect(page).toContain(
      "requireUser: `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/manage`)}`",
    );
    expect(page).toContain("`${COMMUNITY_PATH}?notice=manage-staff`");
  });

  test("capability gate + membership doors read the unified identity", () => {
    expect(page).toContain("actorContext(user.id, user.role ?? 0)");
    expect(pageContext).toContain("memberSnapshot(");
    // Layout role prop is the same unified role (effectiveRole when
    // the viewer resolved, EmDash role flag-dark).
    expect(page).toContain("role={user.role ?? 0}");
    // No second rights system in the page: no raw role thresholds,
    // classroom Editor 40 stays in the capability table / routes.
    expect(page).not.toMatch(/role\s*>=\s*\d/);
    expect(page).not.toMatch(/effectiveRole\s*>=\s*\d/);
  });
});
