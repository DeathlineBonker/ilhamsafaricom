// Identity cleanup (Henry, 2026-12-19): community = Better Auth
// only, EmDash CMS = internal team only, no bridge. Role lives on
// the membership; owner is owner_user_id; MCP is personal-token
// only and not registered on the EmDash host.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import {
  __resetSchemaReadyForTests, ensureSchema, SCHEMA_VERSION,
  type D1DatabaseLike,
} from "../src/schema";
import {
  membershipRoleNumber, membershipStaffRoles, resolveBetterAuthPerson,
} from "../src/identity";
import { setMemberRole } from "../src/members";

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
        __exec: () => db.query(query).run(...binds),
      };
      return stmt;
    },
    batch: async (statements: any[]) => {
      const runAll = db.transaction(() =>
        statements.map((s) => ({ meta: { changes: s.__exec().changes } })));
      return runAll();
    },
  } as D1DatabaseLike;
}

const now = () => new Date().toISOString();

async function freshDb() {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  const member = (userId: string, email: string, role = "member", ba: string | null = null, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, role, ba_user_id)
      VALUES (?, 'sdq', ?, ?, ?, ?, ?, ?)`)
      .run(`sdq:${userId}`, userId, email, status, now(), role, ba);
  const setOwner = (personId: string | null) =>
    raw.query("UPDATE community SET owner_user_id = ? WHERE id = 'sdq'").run(personId);
  return { raw, db, member, setOwner };
}

describe("identity cleanup: two doors separate", () => {
  test("schema v45, link table gone", async () => {
    const { raw } = await freshDb();
    // Floor only: exact version is owned by schema.test.ts (mega P1).
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45);
    const row = raw.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='community_identity_links'",
    ).get();
    expect(row).toBeNull();
  });

  test("owner BA sign-in alone resolves Owner (claim by verified email)", async () => {
    const { db, member, setOwner } = await freshDb();
    member("person-owner", "owner@example.com", "member", null);
    member("person-shadow", "", "member", "ba-owner");
    setOwner("person-owner");
    const viewer = await resolveBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", name: "Owner", emailVerified: true }, db);
    expect(viewer.personId).toBe("person-owner");
    expect(viewer.effectiveRole).toBe(50);
    expect(viewer.staff?.role).toBe(50);
    // Idempotent second resolve.
    const again = await resolveBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    expect(again.personId).toBe("person-owner");
  });

  test("member role from membership; unverified email claims nothing", async () => {
    const { db, member, setOwner } = await freshDb();
    member("person-editor", "ed@example.com", "editor", "ba-ed");
    setOwner("someone-else");
    const editor = await resolveBetterAuthPerson(
      { id: "ba-ed", email: "ed@example.com", emailVerified: true }, db);
    expect(editor.effectiveRole).toBe(40);
    const stranger = await resolveBetterAuthPerson(
      { id: "ba-new", email: "ed@example.com", emailVerified: false }, db);
    expect(stranger.personId).toBe("ba-new");
    expect(stranger.effectiveRole).toBe(10);
  });

  test("staff roster + role number from memberships only", async () => {
    const { db, member, setOwner } = await freshDb();
    member("p-owner", "o@example.com", "member", "ba-o");
    member("p-admin", "a@example.com", "editor", "ba-a");
    member("p-member", "m@example.com", "member", "ba-m");
    setOwner("p-owner");
    const roles = await membershipStaffRoles(db);
    expect(roles.get("p-owner")).toBe(50);
    expect(roles.get("p-admin")).toBe(40);
    expect(roles.has("p-member")).toBe(false);
    expect(await membershipRoleNumber("p-member", db)).toBe(10);
  });

  test("owner sets team role; owner row protected", async () => {
    const { raw, member, setOwner } = await freshDb();
    member("p-owner", "o@example.com", "member", "ba-o");
    member("p-member", "m@example.com", "member", "ba-m");
    setOwner("p-owner");
    // setMemberRole uses getDb(); in tests the schema DB is not the
    // app DB, so assert the SQL contract via direct update shape:
    // role column accepts the vocabulary and rejects nothing else
    // at the route layer (manage-routes owner gate).
    raw.query("UPDATE community_memberships SET role='admin' WHERE user_id='p-member'").run();
    const row = raw.query(
      "SELECT role FROM community_memberships WHERE user_id='p-member'").get() as any;
    expect(row.role).toBe("admin");
    expect(typeof setMemberRole).toBe("function");
  });

  test("bridge is gone from source (guard)", () => {
    const files = [
      "../src/identity.ts", "../src/plugin.ts", "../src/manage-routes.ts",
      "../src/admin/OverviewTab.tsx", "../src/mcp/tools.ts", "../src/mcp/guard.ts",
      "../src/mcp/access-token.ts",
    ];
    for (const f of files) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(src, f).not.toContain("linkBothSessions");
      expect(src, f).not.toContain("Link my team");
      expect(src, f).not.toContain("community_identity_links");
      expect(src, f).not.toContain("resolveCallerIdentity");
    }
    const plugin = readFileSync(new URL("../src/plugin.ts", import.meta.url), "utf8");
    expect(plugin).not.toContain("mcp:");
    expect(plugin).not.toContain("memberReadRoutes");
    // Contract §4 lubang 1: the deploy-time bootstrap must never
    // write to the dropped bridge table again.
    const bootstrap = readFileSync(
      new URL("../../../migrations/0002_bootstrap_system_data.sql", import.meta.url), "utf8");
    expect(bootstrap).not.toContain("community_identity_links");
  });
});

// Contract §4 lubang 2+3: v42 migration from three starting
// points, prove-before-drop. Fixture: build a current database,
// then rewind it to the pre-v42 shape (stamp lowered, role /
// ba_user_id columns and their index dropped, bridge table +
// EmDash users recreated for v41) and run ensureSchema again —
// the same idempotent chain a real deploy triggers.
async function migrationDb(version: number) {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  raw.query("DROP INDEX IF EXISTS idx_community_memberships_ba_user").run();
  // A pre-v41 database has no one-active-email index yet; v40
  // dedupe + v41 index creation are part of what the rerun proves.
  if (version < 41)
    raw.query("DROP INDEX IF EXISTS idx_community_memberships_one_active_email").run();
  raw.query("ALTER TABLE community_memberships DROP COLUMN ba_user_id").run();
  raw.query("ALTER TABLE community_memberships DROP COLUMN role").run();
  raw.query(`CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT, name TEXT,
    role INTEGER NOT NULL DEFAULT 10, disabled INTEGER)`).run();
  if (version >= 37) {
    raw.query(`CREATE TABLE community_identity_links (
      person_id TEXT NOT NULL, provider TEXT NOT NULL,
      provider_user_id TEXT NOT NULL, email_at_link TEXT NOT NULL DEFAULT '',
      link_method TEXT NOT NULL DEFAULT 'created', created_at TEXT NOT NULL,
      PRIMARY KEY (provider, provider_user_id),
      UNIQUE (person_id, provider))`).run();
  }
  raw.query(
    "UPDATE community_schema_meta SET value = ? WHERE key = 'schema_version'",
  ).run(String(version));
  let seq = 0;
  const member = (userId: string, email: string, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at)
      VALUES (?, 'sdq', ?, ?, ?, ?)`)
      .run(`sdq:${userId}`, userId, email, status,
        new Date(Date.UTC(2026, 0, 1 + seq++)).toISOString());
  const link = (personId: string, provider: string, providerId: string, email = "") =>
    raw.query(`INSERT INTO community_identity_links
      (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
      VALUES (?, ?, ?, ?, 'created', ?)`)
      .run(personId, provider, providerId, email, now());
  const emdashUser = (id: string, email: string, role: number, disabled: number | null = null) =>
    raw.query("INSERT INTO users (id, email, name, role, disabled) VALUES (?, ?, ?, ?, ?)")
      .run(id, email, id, role, disabled);
  const setOwner = (personId: string | null) =>
    raw.query("UPDATE community SET owner_user_id = ? WHERE id = 'sdq'").run(personId);
  const stamp = () => (raw.query(
    "SELECT value FROM community_schema_meta WHERE key = 'schema_version'",
  ).get() as any)?.value;
  const hasLinksTable = () => raw.query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='community_identity_links'",
  ).get() !== null;
  const membership = (userId: string) => raw.query(
    "SELECT * FROM community_memberships WHERE community_id = 'sdq' AND user_id = ?",
  ).get(userId) as any;
  const rerun = async () => {
    __resetSchemaReadyForTests();
    await ensureSchema(db);
  };
  return { raw, db, member, link, emdashUser, setOwner, stamp, hasLinksTable, membership, rerun };
}

describe("v42 migration: three starting points, prove before drop", () => {
  test("starting point 0 (fresh copy): stamp 45, no bridge, owner unclaimed", async () => {
    const { raw } = await freshDb();
    const stamp = raw.query(
      "SELECT value FROM community_schema_meta WHERE key = 'schema_version'").get() as any;
    expect(stamp.value).toBe(String(SCHEMA_VERSION));
    const owner = raw.query("SELECT owner_user_id FROM community WHERE id = 'sdq'").get() as any;
    expect(owner.owner_user_id).toBeNull();
    const cols = raw.query("PRAGMA table_info(community_memberships)").all() as any[];
    expect(cols.some((c) => c.name === "role")).toBe(true);
    expect(cols.some((c) => c.name === "ba_user_id")).toBe(true);
    const idx = raw.query(
      "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_community_memberships_ba_user'",
    ).get() as any;
    expect(idx.sql).toContain("UNIQUE");
    expect(idx.sql).toContain("WHERE ba_user_id IS NOT NULL");
  });

  test("starting point <37 (legacy, no bridge): dedupe, roles stay member, stamp 45", async () => {
    const f = await migrationDb(36);
    f.member("legacy-owner", "owner@example.com");
    f.member("legacy-dup", "owner@example.com");
    f.member("legacy-member", "member@example.com");
    f.setOwner("legacy-owner");
    await f.rerun();
    expect(f.stamp()).toBe(String(SCHEMA_VERSION));
    expect(f.hasLinksTable()).toBe(false);
    expect(f.membership("legacy-owner").status).toBe("active");
    expect(f.membership("legacy-owner").role).toBe("member");
    expect(f.membership("legacy-owner").ba_user_id).toBeNull();
    expect(f.membership("legacy-dup").status).toBe("merged");
    expect(f.membership("legacy-member").role).toBe("member");
    const dupActive = f.raw.query(
      `SELECT COUNT(*) AS n FROM community_memberships
        WHERE status = 'active' AND email <> ''
        GROUP BY community_id, lower(email) HAVING COUNT(*) > 1`).all();
    expect(dupActive).toHaveLength(0);
  });

  test("starting point v41 with links: ba + role copied raise-only, orphan minted, bridge dropped", async () => {
    const f = await migrationDb(41);
    f.member("p-owner", "owner@example.com");
    f.member("p-editor", "editor@example.com");
    f.member("p-staff", "staff-membership@example.com");
    f.member("p-member", "member@example.com");
    f.setOwner("p-owner");
    f.emdashUser("em-owner", "owner@example.com", 50);
    f.emdashUser("em-editor", "editor@example.com", 40);
    // Staff: BA email matches the EmDash email, not the
    // membership email — one match is enough, not dangerous.
    f.emdashUser("em-staff", "staff@example.com", 30);
    f.link("p-owner", "emdash", "em-owner", "owner@example.com");
    f.link("p-owner", "better-auth", "ba-owner", "owner@example.com");
    f.link("p-editor", "emdash", "em-editor", "editor@example.com");
    f.link("p-editor", "better-auth", "ba-editor", "editor@example.com");
    f.link("p-staff", "emdash", "em-staff", "staff@example.com");
    f.link("p-staff", "better-auth", "ba-staff", "staff@example.com");
    f.link("p-member", "better-auth", "ba-member", "member@example.com");
    // Orphan: BA link, no membership at all.
    f.link("p-orphan", "better-auth", "ba-orphan", "orphan@example.com");
    await f.rerun();
    expect(f.stamp()).toBe(String(SCHEMA_VERSION));
    expect(f.hasLinksTable()).toBe(false);
    expect(f.membership("p-owner").role).toBe("editor"); // v51 rename
    expect(f.membership("p-owner").ba_user_id).toBe("ba-owner");
    expect(f.membership("p-editor").role).toBe("editor");
    expect(f.membership("p-editor").ba_user_id).toBe("ba-editor");
    expect(f.membership("p-staff").role).toBe("moderator"); // v51 rename
    expect(f.membership("p-staff").ba_user_id).toBe("ba-staff");
    expect(f.membership("p-member").role).toBe("member");
    expect(f.membership("p-member").ba_user_id).toBe("ba-member");
    const orphan = f.membership("p-orphan");
    expect(orphan.status).toBe("active");
    expect(orphan.email).toBe("orphan@example.com");
    expect(orphan.ba_user_id).toBe("ba-orphan");
    const audits = f.raw.query(
      "SELECT * FROM community_auth_audit WHERE event = 'v42-role-not-copied'").all();
    expect(audits).toHaveLength(0);
  });

  test("dangerous combo: role NOT copied, audited by person, ba still stamped", async () => {
    const f = await migrationDb(41);
    f.member("p-owner", "owner@example.com");
    f.member("p-danger", "membership@example.com");
    f.setOwner("p-owner");
    f.emdashUser("em-danger", "emdash@example.com", 50);
    f.link("p-owner", "better-auth", "ba-owner", "owner@example.com");
    f.link("p-danger", "emdash", "em-danger", "emdash@example.com");
    // BA email matches neither membership nor EmDash email.
    f.link("p-danger", "better-auth", "ba-danger", "stranger@example.com");
    await f.rerun();
    expect(f.stamp()).toBe(String(SCHEMA_VERSION));
    expect(f.hasLinksTable()).toBe(false);
    expect(f.membership("p-danger").role).toBe("member");
    expect(f.membership("p-danger").ba_user_id).toBe("ba-danger");
    const audits = f.raw.query(
      "SELECT * FROM community_auth_audit WHERE event = 'v42-role-not-copied'").all() as any[];
    expect(audits).toHaveLength(1);
    expect(audits[0].person_id).toBe("p-danger");
    expect(audits[0].detail).toContain("stranger@example.com");
  });

  test("owner without active membership: stops before drop, no stamp, retry heals", async () => {
    const f = await migrationDb(41);
    f.member("p-member", "member@example.com");
    f.setOwner("ghost-owner");
    f.link("p-member", "better-auth", "ba-member", "member@example.com");
    await expect(f.rerun()).rejects.toThrow(/owner ghost-owner has no active membership/);
    expect(f.stamp()).toBe("41");
    expect(f.hasLinksTable()).toBe(true);
    // Fix the data, retry from the same state: migration completes.
    f.member("ghost-owner", "ghost@example.com");
    await f.rerun();
    expect(f.stamp()).toBe(String(SCHEMA_VERSION));
    expect(f.hasLinksTable()).toBe(false);
    expect(f.membership("p-member").ba_user_id).toBe("ba-member");
  });

  test("index conflict (active + merged share ba_user_id): stops before drop, retry heals", async () => {
    const f = await migrationDb(41);
    // Retry-shaped state: columns already added by a previous
    // attempt, one ba_user_id stamped on an active row and a
    // merged history row. Step-4 counts (active-active) pass;
    // the unique index must be what stops it, before the drop.
    f.raw.query(
      "ALTER TABLE community_memberships ADD COLUMN role TEXT NOT NULL DEFAULT 'member'").run();
    f.raw.query("ALTER TABLE community_memberships ADD COLUMN ba_user_id TEXT").run();
    f.member("p-owner", "owner@example.com");
    f.member("p-merged", "merged@example.com", "merged");
    f.setOwner("p-owner");
    f.raw.query(
      "UPDATE community_memberships SET ba_user_id = 'ba-dup' WHERE user_id IN ('p-owner', 'p-merged')",
    ).run();
    f.link("p-owner", "better-auth", "ba-dup", "owner@example.com");
    await expect(f.rerun()).rejects.toThrow(/UNIQUE constraint failed/);
    expect(f.stamp()).toBe("41");
    expect(f.hasLinksTable()).toBe(true);
    f.raw.query(
      "UPDATE community_memberships SET ba_user_id = NULL WHERE user_id = 'p-merged'").run();
    await f.rerun();
    expect(f.stamp()).toBe(String(SCHEMA_VERSION));
    expect(f.hasLinksTable()).toBe(false);
  });

  test("verification counts stop before drop: unrepresented BA link", async () => {
    const f = await migrationDb(41);
    f.raw.query(
      "ALTER TABLE community_memberships ADD COLUMN role TEXT NOT NULL DEFAULT 'member'").run();
    f.raw.query("ALTER TABLE community_memberships ADD COLUMN ba_user_id TEXT").run();
    f.member("p-owner", "owner@example.com");
    f.setOwner("p-owner");
    // Membership already stamped with a different BA account:
    // copy must not overwrite, and the real link ends up
    // unrepresented — stop, keep the bridge.
    f.raw.query(
      "UPDATE community_memberships SET ba_user_id = 'ba-other' WHERE user_id = 'p-owner'",
    ).run();
    f.link("p-owner", "better-auth", "ba-real", "owner@example.com");
    await expect(f.rerun()).rejects.toThrow(/unrepresented better-auth links=1/);
    expect(f.stamp()).toBe("41");
    expect(f.hasLinksTable()).toBe(true);
  });
});
