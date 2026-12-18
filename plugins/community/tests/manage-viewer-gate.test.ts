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
import { resolveViewer, viewerUser } from "../../../src/lib/identity";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const page = src("src/pages/community/[slug]/manage.astro");
const dataDoor = src("src/pages/api/community/manage/[route].ts");
const pageContext = src("plugins/community/src/page-context.ts");

describe("manage page viewer gate (Tahap 4 §3.2)", () => {
  test("viewer wins, legacy locals.user is the fallback", () => {
    // Kontrak E: viewerUser runs inside the one page ritual.
    expect(pageContext).toContain("viewerUser(locals)");
    expect(page).not.toContain("Astro.locals.user");
  });

  test("page precedence matches the Manage data door precedence", () => {
    // Both doors derive the actor via the same viewerUser.
    expect(dataDoor).toContain("viewerUser(locals");
  });

  test("flag-dark identity is the legacy identity (behavior identical)", async () => {
    // Kontrak I behaviour, not source locks: with no Workers env the
    // flag reads off, resolveViewer skips the Better Auth lookup and
    // returns the legacy identity — personId = EmDash id,
    // effectiveRole = EmDash role, staff only at staff role.
    // (Middleware filling locals.viewer stays locked in
    // identity-link.test.ts site wiring.)
    const req = new Request("https://shop.example/community/sdq/manage");
    const staff = await resolveViewer(req, {
      user: { id: "emdash-1", email: "s@example.com", name: "S", role: 30 },
    });
    expect(staff).toMatchObject({
      personId: "emdash-1", effectiveRole: 30, member: null,
      staff: { emdashUserId: "emdash-1", role: 30 },
    });
    const sub = await resolveViewer(req, {
      user: { id: "emdash-2", email: "m@example.com", role: 10 },
    });
    expect(sub).toMatchObject({ personId: "emdash-2", effectiveRole: 10, staff: null });
    expect(await resolveViewer(req, {})).toBeNull();
    // viewerUser never mixes the EmDash session's fields into the
    // member viewer (mismatch = member identity only).
    expect(viewerUser({
      viewer: { personId: "p1", email: null, name: null, avatarUrl: null, member: null, staff: null, effectiveRole: 20 } as never,
      user: { id: "legacy", email: "l@example.com", name: "L", role: 50, avatarUrl: "https://x.test/a.png" },
    })).toEqual({
      id: "p1", email: "", name: "", role: 20, avatarUrl: null,
    });
  });

  test("anon and non-moderator redirects unchanged", () => {
    // Same targets, now ritual options (requireUser + guard).
    expect(page).toContain(
      "requireUser: `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/manage`)}`",
    );
    expect(page).toContain("`${COMMUNITY_PATH}?notice=manage-staff`");
  });

  test("Stage 2: unlinked team gets link hint, ordinary member refused, no rights opened", () => {
    // Hint only when the member email belongs to a live staff
    // account that is not this person; email alone grants nothing.
    expect(page).toContain("hasUnlinkedTeamIdentity(user.email, user.id)");
    expect(page).toContain("Your team access is not linked yet");
    // Hint branch renders no Manage admin; refusal target unchanged.
    // (Hint copy/JSX shape: live screenshot acceptance, Kontrak I —
    // behaviour of hasUnlinkedTeamIdentity is identity-link.test.ts.)
    expect(page).toContain("return linkHint ? null : `${COMMUNITY_PATH}?notice=manage-staff`;");
  });

  test("capability gate + membership doors read the unified identity", () => {
    expect(page).toContain("actorContext(user.id, user.role ?? 0)");
    // Layout role prop is the same unified role (effectiveRole when
    // the viewer resolved, EmDash role flag-dark).
    expect(page).toContain("role={user.role ?? 0}");
    // No second rights system in the page: no raw role thresholds,
    // classroom Editor 40 stays in the capability table / routes.
    expect(page).not.toMatch(/role\s*>=\s*\d/);
    expect(page).not.toMatch(/effectiveRole\s*>=\s*\d/);
  });
});
