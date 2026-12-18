// Tahap 3 slice A identity bridge (contract §3.1/§3.2/§3.5):
// resolveViewer is the one ensureBetterAuthPerson caller, Manage
// identity route (ceremony / owner-approved / conflicts), ban
// revokes ba_session, one logout closes both doors honestly.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import {
  __resetSchemaReadyForTests, ensureSchema, type D1DatabaseLike,
} from "../src/schema";
import {
  ensureBetterAuthPerson, listIdentityConflicts,
  provisionExistingEmDashLinks, revokeBetterAuthSessionsForPerson,
  revokeBetterAuthSessionsForPersons,
} from "../src/identity";
import { handleManageRoute, ManageRouteError } from "../src/manage-routes";
import type { ActorContext } from "../src/admin-team";
import {
  handleMemberAuthRequest, type MemberAuthEnv,
} from "../../../src/lib/member-auth";

const ROOT = new URL("../../../", import.meta.url).pathname;
const src = (p: string) => readFileSync(`${ROOT}${p}`, "utf8");
const now = () => new Date().toISOString();

function d1(db: any): D1DatabaseLike {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => {
          const r = db.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}

async function freshDb(withBaTables = true) {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  if (withBaTables)
    raw.exec(readFileSync(`${ROOT}migrations/0001_member_auth_ba_tables.sql`, "utf8"));
  const member = (userId: string, email: string, _staffRole = 0, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at)
      VALUES (?, 'sdq', ?, ?, ?, ?)`)
      .run(`sdq:${userId}`, userId, email, status, now());
  const setOwner = (personId: string) =>
    raw.query("UPDATE community SET owner_user_id = ? WHERE id = 'sdq'").run(personId);
  const baSession = (id: string, baUserId: string) => {
    raw.query(`INSERT OR IGNORE INTO ba_user
      (id, name, email, "emailVerified", image, "createdAt", "updatedAt")
      VALUES (?, ?, ?, 1, NULL, ?, ?)`)
      .run(baUserId, baUserId, `${baUserId}@example.com`, now(), now());
    raw.query(`INSERT INTO ba_session
      (id, "expiresAt", token, "createdAt", "updatedAt", "userId")
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, now(), `hash-${id}`, now(), now(), baUserId);
  };
  const sessionCount = (baUserId?: string) => (raw.query(
    baUserId
      ? 'SELECT count(*) AS c FROM ba_session WHERE "userId" = ?'
      : "SELECT count(*) AS c FROM ba_session",
  ).get(...(baUserId ? [baUserId] : [])) as any).c as number;
  return { raw, db, member, setOwner, baSession, sessionCount };
}

describe("ban revoke ba_session (§3.5)", () => {
  test("revokes only the banned person's linked sessions, audited", async () => {
    const { raw, db, member, baSession, sessionCount } = await freshDb();
    member("person-a", "a@example.com");
    member("person-b", "b@example.com");
    await provisionExistingEmDashLinks(db);
    await ensureBetterAuthPerson(
      { id: "ba-a", email: "a@example.com", emailVerified: true }, db);
    await ensureBetterAuthPerson(
      { id: "ba-b", email: "b@example.com", emailVerified: true }, db);
    baSession("s1", "ba-a"); baSession("s2", "ba-a"); baSession("s3", "ba-b");

    expect(await revokeBetterAuthSessionsForPerson("person-a", "person-owner", db))
      .toEqual({ revoked: 2 });
    expect(sessionCount("ba-a")).toBe(0);
    expect(sessionCount("ba-b")).toBe(1);
    // Repeat revoke (unban never resurrects; re-ban is a no-op).
    expect(await revokeBetterAuthSessionsForPerson("person-a", "person-owner", db))
      .toEqual({ revoked: 0 });
    const audit = raw.query(
      "SELECT event, detail, actor_person_id FROM community_auth_audit WHERE event = 'identity.sessions-revoked'",
    ).all() as any[];
    expect(audit).toEqual([{
      event: "identity.sessions-revoked",
      detail: "better-auth:sessions=2;persons=1",
      actor_person_id: "person-owner",
    }]);
  });

  test("bulk revoke across persons; unlinked person revokes 0", async () => {
    const { db, member, baSession, sessionCount } = await freshDb();
    member("person-a", "a@example.com");
    member("person-b", "b@example.com");
    await ensureBetterAuthPerson(
      { id: "ba-a", email: "a@example.com", emailVerified: true }, db);
    await ensureBetterAuthPerson(
      { id: "ba-b", email: "b@example.com", emailVerified: true }, db);
    baSession("s1", "ba-a"); baSession("s2", "ba-b");
    expect(await revokeBetterAuthSessionsForPersons(
      ["person-a", "person-b", "person-ghost"], "actor", db))
      .toEqual({ revoked: 2 });
    expect(sessionCount()).toBe(0);
  });

  test("missing ba_session table (flag dark) revokes 0, never fails the ban", async () => {
    const { db, member } = await freshDb(false);
    member("person-a", "a@example.com");
    expect(await revokeBetterAuthSessionsForPerson("person-a", "actor", db))
      .toEqual({ revoked: 0 });
  });

  test("members.ts wires revoke into ban, remove, and bulk", () => {
    const members = src("plugins/community/src/members.ts");
    expect(members).toContain("revokeBetterAuthSessionsForPerson(userId, actor)");
    expect(members).toContain("revokeBetterAuthSessionsForPersons(ids, actor)");
    // Tombstone first, then revoke (contract order).
    expect(members.indexOf('writeTombstone(actor, userId, "ban"'))
      .toBeLessThan(members.lastIndexOf("revokeBetterAuthSessionsForPerson"));
  });
});

describe("owner conflict surface (§3.2)", () => {
  test("ambiguous refusals listed, routine noise excluded", async () => {
    const { raw, db, member } = await freshDb();
    member("emdash-a", "dup@example.com");
    member("emdash-b", "dup@example.com", 10, "left"); // v41: twin non-aktif
    member("emdash-staff", "staff@example.com", 20);
    // Kontrak D: staff-ness is the LIVE EmDash role, never the
    // staff_role mirror — give emdash-staff a live users row.
    raw.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT, role INTEGER, disabled INTEGER)`);
    raw.query("INSERT INTO users (id, email, role, disabled) VALUES (?, ?, ?, 0)")
      .run("emdash-staff", "staff@example.com", 20);
    // A stale mirror alone (downgraded staff, no live role) must
    // NOT refuse: this person links as an ordinary member.
    member("emdash-stale", "stale@example.com", 20);
    await ensureBetterAuthPerson(
      { id: "ba-amb", email: "dup@example.com", emailVerified: true }, db);
    await ensureBetterAuthPerson(
      { id: "ba-staff", email: "staff@example.com", emailVerified: true }, db);
    await ensureBetterAuthPerson(
      { id: "ba-new", email: "new@example.com", emailVerified: true }, db);
    await ensureBetterAuthPerson(
      { id: "ba-stale", email: "stale@example.com", emailVerified: true }, db);
    const staleLink = raw.query(
      `SELECT person_id FROM community_identity_links
        WHERE provider = 'better-auth' AND provider_user_id = 'ba-stale'`,
    ).get() as any;
    expect(staleLink?.person_id).toBe("emdash-stale");
    const conflicts = await listIdentityConflicts(50, db);
    // Staff verified-email is refused (email never lifts team
    // rights); ambiguous + staff-requires-ceremony both surface.
    expect(conflicts.map((c) => c.detail).sort()).toEqual([
      "verified-email:ambiguous",
      "verified-email:staff-requires-ceremony",
    ]);
    // Reasons only: no email ever reaches the conflict surface.
    expect(JSON.stringify(conflicts)).not.toContain("@example.com");
  });
});

const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
  userId: "u1", role: 20, isOwner: false, moderatorCategories: [], ...over,
});

describe("Manage identity route (§3.2)", () => {
  test("ceremony: both sessions same email link team access", async () => {
    const { db, member, setOwner } = await freshDb();
    member("emdash-staff", "team@example.com", 20);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    const deps = {
      identityDb: db,
      resolveActor: async () => actor({ userId: "emdash-staff" }),
      resolveIdentitySessions: async () => ({
        emdashUser: { id: "emdash-staff", email: "team@example.com", role: 20 },
        baUser: { id: "ba-staff", email: "Team@Example.com", emailVerified: true },
      }),
    };
    const status: any = await handleManageRoute(
      "identity", { action: "status" },
      { id: "emdash-staff", role: 20 }, deps);
    expect(status.sessions).toEqual({ emdash: true, better_auth: true, same_email: true });
    expect(status.conflicts).toBeUndefined(); // staff never see conflicts
    const linked: any = await handleManageRoute(
      "identity", { action: "link-my-team-access" },
      { id: "emdash-staff", role: 20 }, deps);
    expect(linked).toMatchObject({ ok: true, person_id: "emdash-staff" });
    expect(linked.links.map((l: any) => l.provider).sort())
      .toEqual(["better-auth", "emdash"]);
  });

  test("ceremony refusals are honest: missing session, email mismatch, foreign sessions", async () => {
    const { db, member } = await freshDb();
    member("emdash-staff", "team@example.com", 20);
    await provisionExistingEmDashLinks(db);
    const base = {
      identityDb: db,
      resolveActor: async () => actor({ userId: "emdash-staff" }),
    };
    await expect(handleManageRoute("identity",
      { action: "link-my-team-access" }, { id: "emdash-staff", role: 20 },
      { ...base, resolveIdentitySessions: async () => ({
        emdashUser: { id: "emdash-staff", email: "team@example.com" }, baUser: null,
      }) })).rejects.toMatchObject({ status: 400 });
    await expect(handleManageRoute("identity",
      { action: "link-my-team-access" }, { id: "emdash-staff", role: 20 },
      { ...base, resolveIdentitySessions: async () => ({
        emdashUser: { id: "emdash-staff", email: "team@example.com" },
        baUser: { id: "ba-x", email: "other@example.com" },
      }) })).rejects.toMatchObject({
        status: 400,
        message: "Both sessions must use the same email to link team access.",
      });
    await expect(handleManageRoute("identity",
      { action: "link-my-team-access" }, { id: "emdash-staff", role: 20 },
      { ...base, resolveIdentitySessions: async () => ({
        emdashUser: { id: "emdash-other", email: "same@example.com" },
        baUser: { id: "ba-other", email: "same@example.com" },
      }) })).rejects.toMatchObject({ status: 403 });
  });

  test("owner-approved + links + conflicts are owner-only; member route is staff-gated", async () => {
    const { db, member, setOwner } = await freshDb();
    member("emdash-owner", "owner@example.com", 50);
    member("person-claude", "claude@example.com", 20);
    setOwner("emdash-owner");
    const staffDeps = {
      identityDb: db,
      resolveActor: async () => actor({ userId: "person-claude" }),
    };
    await expect(handleManageRoute("identity",
      { action: "owner-approved-link", person_id: "person-claude",
        provider: "better-auth", provider_user_id: "ba-claude" },
      { id: "person-claude", role: 20 }, staffDeps))
      .rejects.toMatchObject({ status: 403 });
    await expect(handleManageRoute("identity",
      { action: "conflicts" }, { id: "person-claude", role: 20 }, staffDeps))
      .rejects.toMatchObject({ status: 403 });
    // Assigned moderator / member never reach the identity route.
    await expect(handleManageRoute("identity",
      { action: "status" }, { id: "mod", role: 10 },
      { identityDb: db, resolveActor: async () =>
        actor({ userId: "mod", role: 10, moderatorCategories: ["cat1"] }) }))
      .rejects.toBeInstanceOf(ManageRouteError);

    const ownerDeps = {
      identityDb: db,
      resolveActor: async () =>
        actor({ userId: "emdash-owner", role: 50, isOwner: true }),
    };
    const approved: any = await handleManageRoute("identity",
      { action: "owner-approved-link", person_id: "person-claude",
        provider: "better-auth", provider_user_id: "ba-claude",
        email: "claude@example.com" },
      { id: "emdash-owner", role: 50 }, ownerDeps);
    expect(approved).toMatchObject({ ok: true, person_id: "person-claude" });
    expect(approved.links[0].link_method).toBe("owner-approved");
    const status: any = await handleManageRoute("identity",
      { action: "status" }, { id: "emdash-owner", role: 50 }, ownerDeps);
    expect(status.is_owner).toBe(true);
    expect(Array.isArray(status.conflicts)).toBe(true);
    await expect(handleManageRoute("identity",
      { action: "owner-approved-link", person_id: "person-claude",
        provider: "nope", provider_user_id: "x" },
      { id: "emdash-owner", role: 50 }, ownerDeps))
      .rejects.toMatchObject({ status: 400 });
    await expect(handleManageRoute("identity",
      { action: "bogus" }, { id: "emdash-owner", role: 50 }, ownerDeps))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe("one provisioning caller (§3.1 guard)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = `${dir}/${name}`;
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
  test("ensureBetterAuthPerson is called only from src/lib/identity.ts", () => {
    const files = [
      ...walk(`${ROOT}src`), ...walk(`${ROOT}plugins/community/src`),
    ].filter((f) => /\.(ts|tsx|astro)$/.test(f));
    const callers = files.filter((f) =>
      /ensureBetterAuthPerson\s*\(/.test(readFileSync(f, "utf8"))
      && !f.endsWith("plugins/community/src/identity.ts"));
    expect(callers).toEqual([`${ROOT}src/lib/identity.ts`]);
  });
  test("resolveViewer ensures before resolvePerson, flag + BA session only", () => {
    const site = src("src/lib/identity.ts");
    expect(site).toContain("if (!flagOn) return");
    expect(site).toContain("if (!baUser) return null;");
    expect(site.indexOf("await ensureBetterAuthPerson(baUser)"))
      .toBeLessThan(site.indexOf("await resolvePerson({ baUser, knownPersonId })"));
  });
});

describe("one logout, both doors (§3.5 guards)", () => {
  test("both layouts sign out member then team, honest on failure", () => {
    // Kontrak G: order + honesty live once in signOutBothDoors.
    const owner = src("src/lib/api.ts");
    expect(owner.indexOf('"/api/auth/sign-out"'))
      .toBeLessThan(owner.indexOf('"/_emdash/api/auth/logout'));
    expect(owner).toContain("may still be signed in");
    for (const layout of ["src/layouts/Base.astro", "src/layouts/CommunityLayout.astro"]) {
      const body = src(layout);
      expect(body).toContain('data-member-session={Astro.locals.viewer?.member ? "1" : "0"}');
      expect(body).toContain("signOutBothDoors");
    }
    expect(src("src/layouts/Base.astro")).toContain("mungkin masih masuk");
  });
  test("middleware clears intent cookies on member sign-out only (EmDash untouched)", () => {
    const middleware = src("src/middleware.ts");
    expect(middleware).toContain('pathname === "/api/auth/sign-out"');
    // PR #260 boundary: community code never hooks EmDash logout.
    expect(middleware).not.toContain('pathname === "/_emdash/api/auth/logout"');
  });
  test("member sign-out with no session succeeds (logout retry is safe)", async () => {
    const raw = new Database(":memory:");
    raw.exec(readFileSync(`${ROOT}migrations/0001_member_auth_ba_tables.sql`, "utf8"));
    const stmt = (sql: string, params: unknown[] = []): any => ({
      bind: (...values: unknown[]) => stmt(sql, values),
      all: async () => ({
        results: raw.query(sql).all(...(params as any[])),
        meta: { changes: 0, last_row_id: 0 },
      }),
      first: async () => raw.query(sql).get(...(params as any[])) ?? null,
      run: async () => {
        const r = raw.query(sql).run(...(params as any[]));
        return { results: [], meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
      },
    });
    const env: MemberAuthEnv = {
      DB: {
        prepare: (sql: string) => stmt(sql),
        batch: async (stmts: any[]) => {
          const out = [];
          for (const st of stmts) {
            try { out.push(await st.all()); } catch { out.push(await st.run()); }
          }
          return out;
        },
        exec: async (sql: string) => { raw.exec(sql); return { count: 0, duration: 0 }; },
      },
      MEMBER_AUTH_ENABLED: "1",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-32",
      BETTER_AUTH_URL: "https://dev.ilhamsafari.com",
      EMDASH_OAUTH_GOOGLE_CLIENT_ID: "dummy-google-client-id",
      EMDASH_OAUTH_GOOGLE_CLIENT_SECRET: "dummy-google-client-secret",
      TURNSTILE_SECRET_KEY: "dummy-turnstile-secret",
    };
    const res = await handleMemberAuthRequest(
      new Request("https://dev.ilhamsafari.com/api/auth/sign-out", {
        method: "POST",
        headers: {
          origin: "https://dev.ilhamsafari.com",
          "content-type": "application/json",
        },
        body: "{}",
      }), env, null, { sendMagicLink: async () => {} });
    expect(res.ok).toBe(true);
  });
});

describe("Manage panel (§3.2 guard)", () => {
  test("Overview carries the link ceremony + owner conflict panel", () => {
    const overview = src("plugins/community/src/admin/OverviewTab.tsx");
    expect(overview).toContain("IdentityPanel");
    expect(overview).toContain("Link my team access");
    expect(overview).toContain("Identity conflicts");
    expect(overview).toContain("Approve link");
    expect(overview).toContain('call<IdentityStatus>("identity"');
  });
});
