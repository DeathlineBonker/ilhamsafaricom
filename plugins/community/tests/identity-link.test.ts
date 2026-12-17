// B2 identity link + resolver behavior (contract §3–§5, audit §4):
// fixture with three distinct ids — person != emdash != better-auth —
// against a real SQLite database (bun:sqlite as D1, same shim as
// one-plan-db.test.ts). Legacy behavior must stay identical: existing
// people keep person_id = EmDash id; a verified email links to the
// existing NON-STAFF member only — email never lifts staff rights
// (Henry 2026-12-17); unlinked MCP staff fail closed.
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
  ensureBetterAuthPerson, findIdentityLink, linkBetterAuthVerifiedEmail,
  linkBothSessions, ownerApprovedLink, personIdForBetterAuth,
  personIdForEmDash, provisionExistingEmDashLinks, resolvePerson,
} from "../src/identity";
import { isOwnerCaller, resolveCallerIdentity, type Caller } from "../src/mcp/guard";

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

const now = () => new Date().toISOString();

async function freshDb() {
  const raw = new Database(":memory:");
  const db = d1(raw);
  __resetSchemaReadyForTests();
  await ensureSchema(db);
  // EmDash core users table (read-only for the resolver; not ours).
  raw.query(`CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT, name TEXT,
    role INTEGER NOT NULL DEFAULT 10, disabled INTEGER)`).run();
  const member = (userId: string, email: string, staffRole = 0, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at, staff_role)
      VALUES (?, 'sdq', ?, ?, ?, ?, ?)`)
      .run(`sdq:${userId}`, userId, email, status, now(), staffRole);
  const emdashUser = (id: string, email: string, role: number, disabled: number | null = null) =>
    raw.query("INSERT INTO users (id, email, name, role, disabled) VALUES (?, ?, ?, ?, ?)")
      .run(id, email, id, role, disabled);
  const setOwner = (personId: string | null) =>
    raw.query("UPDATE community SET owner_user_id = ? WHERE id = 'sdq'").run(personId);
  const auditEvents = () =>
    (raw.query("SELECT event, detail FROM community_auth_audit ORDER BY created_at, rowid")
      .all() as any[]).map((r) => `${r.event}:${r.detail}`);
  return { raw, db, member, emdashUser, setOwner, auditEvents };
}

const gateStub = async () => ({
  activeMember: true, tier: "standard", tier_expires_at: null, points: 0,
  level: 1, overrides: new Set<string>(), read_only: false,
  pending_tier: null, pending_starts_at: null,
}) as any;

describe("schema v37 identity tables", () => {
  test("links + auth audit tables exist, version stamped 37", async () => {
    const { raw } = await freshDb();
    expect(SCHEMA_VERSION).toBe(37);
    const tables = (raw.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'community_%'",
    ).all() as any[]).map((r) => r.name);
    expect(tables).toContain("community_identity_links");
    expect(tables).toContain("community_auth_audit");
    const version = raw.query(
      "SELECT value FROM community_schema_meta WHERE key = 'schema_version'",
    ).get() as any;
    expect(version.value).toBe("37");
  });
});

describe("provisioning existing people", () => {
  test("memberships + owner provision person = emdash id, idempotent, audited", async () => {
    const { db, member, setOwner, auditEvents } = await freshDb();
    member("emdash-owner", "owner@example.com", 50);
    member("emdash-claude", "claude@example.com", 20); // MCP staff account
    member("emdash-member", "member@example.com", 0, "banned");
    setOwner("emdash-owner");
    expect(await provisionExistingEmDashLinks(db)).toBe(3);
    expect(await provisionExistingEmDashLinks(db)).toBe(0);
    expect(await personIdForEmDash("emdash-claude", db)).toBe("emdash-claude");
    expect(await personIdForEmDash("emdash-member", db)).toBe("emdash-member");
    const link = await findIdentityLink("emdash", "emdash-owner", db);
    expect(link?.link_method).toBe("created");
    expect(link?.email_at_link).toBe("owner@example.com");
    expect(auditEvents()).toEqual(["identity.provision-existing:links=3"]);
  });

  test("staff EmDash user without membership is provisioned", async () => {
    const { db, emdashUser } = await freshDb();
    emdashUser("emdash-hello", "hello@example.com", 30);
    emdashUser("emdash-sub", "sub@example.com", 10);
    expect(await provisionExistingEmDashLinks(db)).toBe(1);
    expect(await personIdForEmDash("emdash-hello", db)).toBe("emdash-hello");
    expect(await personIdForEmDash("emdash-sub", db)).toBeNull();
  });
});

describe("verified-email auto-link (§4.2/§4.3/§4.4)", () => {
  test("unique case-insensitive membership match links existing member", async () => {
    const { db, member } = await freshDb();
    member("emdash-member", "Member@Example.com");
    await provisionExistingEmDashLinks(db);
    const result = await linkBetterAuthVerifiedEmail(
      { id: "ba-1", email: "member@example.COM", emailVerified: true }, db);
    expect(result).toEqual({ linked: true, personId: "emdash-member", alreadyLinked: false });
    const viewer = await resolvePerson(
      { baUser: { id: "ba-1", email: "member@example.com", name: "M" } }, db);
    expect(viewer?.personId).toBe("emdash-member");
    expect(viewer?.member).toEqual({ baUserId: "ba-1" });
    expect(viewer?.staff).toBeNull();
    expect(viewer?.effectiveRole).toBe(10);
    expect(viewer?.email).toBe("member@example.com");
  });

  test("unverified, ambiguous, and no-candidate never auto-link", async () => {
    const { db, member, auditEvents } = await freshDb();
    member("emdash-a", "dup@example.com");
    member("emdash-b", "DUP@example.com");
    expect(await linkBetterAuthVerifiedEmail(
      { id: "ba-u", email: "dup@example.com", emailVerified: false }, db))
      .toEqual({ linked: false, reason: "unverified-email" });
    expect(await linkBetterAuthVerifiedEmail(
      { id: "ba-a", email: "dup@example.com", emailVerified: true }, db))
      .toEqual({ linked: false, reason: "ambiguous" });
    expect(await linkBetterAuthVerifiedEmail(
      { id: "ba-n", email: "nobody@example.com", emailVerified: true }, db))
      .toEqual({ linked: false, reason: "no-candidate" });
    expect(await personIdForBetterAuth("ba-a", db)).toBeNull();
    expect(auditEvents()).toEqual([
      "identity.link-refused:verified-email:unverified-email",
      "identity.link-refused:verified-email:ambiguous",
      "identity.link-refused:verified-email:no-candidate",
    ]);
  });

  test("staff/owner verified email NEVER links (email != team rights)", async () => {
    const { db, member, emdashUser, setOwner } = await freshDb();
    member("emdash-staff", "staff@example.com", 20);
    member("emdash-owner", "owner@example.com", 0);
    emdashUser("emdash-staff", "staff@example.com", 20);
    emdashUser("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    expect(await linkBetterAuthVerifiedEmail(
      { id: "ba-s", email: "staff@example.com", emailVerified: true }, db))
      .toEqual({ linked: false, reason: "staff-requires-ceremony" });
    expect(await linkBetterAuthVerifiedEmail(
      { id: "ba-o", email: "owner@example.com", emailVerified: true }, db))
      .toEqual({ linked: false, reason: "staff-requires-ceremony" });
    // They enter as new community members on the BA door instead.
    const ensured = await ensureBetterAuthPerson(
      { id: "ba-s", email: "staff@example.com", emailVerified: true }, db);
    expect(ensured.created).toBe(true);
    expect(ensured.personId).not.toBe("emdash-staff");
    const viewer = await resolvePerson(
      { baUser: { id: "ba-s", email: "staff@example.com" } }, db);
    expect(viewer?.staff).toBeNull();
    expect(viewer?.effectiveRole).toBe(10);
  });

  test("hello: EmDash staff without membership = new BA member, not staff", async () => {
    const { db, emdashUser } = await freshDb();
    emdashUser("emdash-hello", "hello@example.com", 30); // Author, NO membership
    const ensured = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    expect(ensured.created).toBe(true);
    expect(ensured.personId).not.toBe("emdash-hello");
    const viewer = await resolvePerson(
      { baUser: { id: "ba-hello", email: "hello@example.com" } }, db);
    expect(viewer?.staff).toBeNull(); // team rights stay on EmDash door
    expect(viewer?.effectiveRole).toBe(10); // auto-join makes Standard member
  });

  test("placeholder person never self-heals via email", async () => {
    const { db, emdashUser } = await freshDb();
    const first = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    expect(first.created).toBe(true);
    emdashUser("emdash-hello", "hello@example.com", 30);
    const again = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    expect(again).toEqual({ personId: first.personId, created: false });
    expect(await personIdForBetterAuth("ba-hello", db)).toBe(first.personId);
  });

  test("new member gets a fresh person, stable on repeat (§4.1)", async () => {
    const { db } = await freshDb();
    const first = await ensureBetterAuthPerson(
      { id: "ba-new", email: "new@example.com", emailVerified: true }, db);
    const second = await ensureBetterAuthPerson(
      { id: "ba-new", email: "new@example.com", emailVerified: true }, db);
    expect(first.created).toBe(true);
    expect(second).toEqual({ personId: first.personId, created: false });
    expect(first.personId).not.toBe("ba-new");
    const link = await findIdentityLink("better-auth", "ba-new", db);
    expect(link?.link_method).toBe("created");
  });
});

describe("both-sessions ceremony + live staff role (§5)", () => {
  test("BA-first staff: ceremony folds empty EmDash person, member kept", async () => {
    const { db, member, emdashUser } = await freshDb();
    emdashUser("emdash-hello", "hello@example.com", 30);
    await provisionExistingEmDashLinks(db); // EmDash-door person, no membership
    const ensured = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    member(ensured.personId, "hello@example.com", 0); // sign-in auto-join
    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-hello", email: "hello@example.com", role: 30 },
      baUser: { id: "ba-hello", email: "hello@example.com" },
    }, db);
    expect(linked.personId).toBe(ensured.personId);
    const viewer = await resolvePerson(
      { baUser: { id: "ba-hello", email: "hello@example.com" } }, db);
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-hello", role: 30 });
  });

  test("person != emdash != ba: ceremony links, BA-only resolves staff, disable revokes", async () => {
    const { raw, db, emdashUser } = await freshDb();
    // Person born on the BA door first (fresh person_id), staff door
    // account exists separately in EmDash with the same email.
    const { personId } = await ensureBetterAuthPerson(
      { id: "ba-staff", email: "team@example.com", emailVerified: true }, db);
    emdashUser("emdash-staff", "team@example.com", 20);
    expect(personId).not.toBe("emdash-staff");
    expect(personId).not.toBe("ba-staff");

    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-staff", email: "Team@Example.com", role: 20 },
      baUser: { id: "ba-staff", email: "team@example.com" },
    }, db);
    expect(linked.personId).toBe(personId);
    expect(await personIdForEmDash("emdash-staff", db)).toBe(personId);
    expect((await findIdentityLink("emdash", "emdash-staff", db))?.link_method)
      .toBe("both-sessions");

    const baOnly = await resolvePerson(
      { baUser: { id: "ba-staff", email: "team@example.com", name: "Team" } }, db);
    expect(baOnly?.personId).toBe(personId);
    expect(baOnly?.staff).toEqual({ emdashUserId: "emdash-staff", role: 20 });
    expect(baOnly?.effectiveRole).toBe(20);
    expect(baOnly?.member).toEqual({ baUserId: "ba-staff" });

    // Role change / disable in EmDash applies at once (§5.4).
    raw.query("UPDATE users SET role = 50 WHERE id = 'emdash-staff'").run();
    expect((await resolvePerson({ baUser: { id: "ba-staff" } }, db))?.effectiveRole).toBe(50);
    raw.query("UPDATE users SET disabled = 1 WHERE id = 'emdash-staff'").run();
    const disabled = await resolvePerson({ baUser: { id: "ba-staff" } }, db);
    expect(disabled?.staff).toBeNull();
    expect(disabled?.effectiveRole).toBe(10);
  });

  test("email mismatch refused; two different people never merge silently", async () => {
    const { db, member } = await freshDb();
    member("emdash-x", "x@example.com", 20);
    await provisionExistingEmDashLinks(db);
    const { personId } = await ensureBetterAuthPerson(
      { id: "ba-y", email: "y@example.com", emailVerified: true }, db);
    await expect(linkBothSessions({
      emdashUser: { id: "emdash-x", email: "x@example.com", role: 20 },
      baUser: { id: "ba-y", email: "other@example.com" },
    }, db)).rejects.toMatchObject({ code: "IDENTITY_EMAIL_MISMATCH" });
    // Same email on both sessions, but links already point at two
    // different people: manual merge only.
    await expect(linkBothSessions({
      emdashUser: { id: "emdash-x", email: "same@example.com", role: 20 },
      baUser: { id: "ba-y", email: "same@example.com" },
    }, db)).rejects.toMatchObject({ code: "IDENTITY_PERSON_CONFLICT" });
    expect(await personIdForBetterAuth("ba-y", db)).toBe(personId);
  });
});

describe("owner-approved link", () => {
  test("only the explicit owner can approve; service account provisioned", async () => {
    const { db, member, setOwner, auditEvents } = await freshDb();
    member("person-owner", "owner@example.com", 50);
    setOwner("person-owner");
    await expect(ownerApprovedLink({
      actorPersonId: "person-intruder", personId: "person-claude",
      provider: "emdash", providerUserId: "emdash-claude",
    }, db)).rejects.toMatchObject({ code: "IDENTITY_NOT_OWNER" });
    const result = await ownerApprovedLink({
      actorPersonId: "person-owner", personId: "person-claude",
      provider: "emdash", providerUserId: "emdash-claude",
      email: "claude@example.com",
    }, db);
    expect(result.personId).toBe("person-claude");
    expect(await personIdForEmDash("emdash-claude", db)).toBe("person-claude");
    expect((await findIdentityLink("emdash", "emdash-claude", db))?.link_method)
      .toBe("owner-approved");
    expect(auditEvents()).toContain("identity.linked:emdash:owner-approved");
  });

  test("owner merges placeholder BA person into real person", async () => {
    const { db, member, setOwner } = await freshDb();
    member("person-owner", "owner@example.com", 50);
    setOwner("person-owner");
    const placeholder = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    expect(placeholder.created).toBe(true);
    const result = await ownerApprovedLink({
      actorPersonId: "person-owner", personId: "emdash-hello",
      provider: "better-auth", providerUserId: "ba-hello",
      email: "hello@example.com",
    }, db);
    expect(result.personId).toBe("emdash-hello");
    expect(await personIdForBetterAuth("ba-hello", db)).toBe("emdash-hello");
  });
});

describe("resolver legacy + anon", () => {
  test("unlinked EmDash session is byte-identical legacy; anon is null", async () => {
    const { db } = await freshDb();
    const staff = await resolvePerson({
      emdashUser: { id: "emdash-1", email: "s@example.com", name: "S", role: 20 },
    }, db);
    expect(staff).toMatchObject({
      personId: "emdash-1", effectiveRole: 20,
      staff: { emdashUserId: "emdash-1", role: 20 }, member: null,
    });
    const member = await resolvePerson({
      emdashUser: { id: "emdash-2", email: "m@example.com", role: 10 },
    }, db);
    expect(member).toMatchObject({ personId: "emdash-2", effectiveRole: 10, staff: null });
    expect(await resolvePerson({}, db)).toBeNull();
    const unlinkedBa = await resolvePerson({ baUser: { id: "ba-x" } }, db);
    expect(unlinkedBa?.personId).toBe("better-auth:ba-x");
    expect(unlinkedBa?.effectiveRole).toBe(10);
  });
});

describe("MCP caller identity (guard)", () => {
  const community = { id: "sdq" } as any;

  test("linked caller: domain touches use personId, emdash id kept apart", async () => {
    const { db, member, setOwner } = await freshDb();
    member("person-owner", "owner@example.com", 50);
    member("person-claude", "claude@example.com", 20);
    setOwner("person-owner");
    await ownerApprovedLink({
      actorPersonId: "person-owner", personId: "person-claude",
      provider: "emdash", providerUserId: "emdash-claude",
    }, db);
    const gateCalls: string[] = [];
    const caller = await resolveCallerIdentity({
      emdashUserId: "emdash-claude", role: 20, community, db,
      gateContextFn: (async (userId: string) => { gateCalls.push(userId); return gateStub(); }) as any,
    });
    expect(caller.personId).toBe("person-claude");
    expect(caller.userId).toBe("person-claude");
    expect(caller.emdashUserId).toBe("emdash-claude");
    expect(caller.status).toBe("active"); // membership keyed by person
    expect(gateCalls).toEqual(["person-claude"]);
    expect(caller.staff).toBe(true);
  });

  test("first call provisions existing staff membership (any staff account)", async () => {
    const { db, member } = await freshDb();
    member("emdash-claude", "claude@example.com", 20);
    const caller = await resolveCallerIdentity({
      emdashUserId: "emdash-claude", role: 20, community, db,
      gateContextFn: gateStub,
    });
    expect(caller.personId).toBe("emdash-claude");
    expect(caller.activeMember).toBe(true);
  });

  test("unlinked staff with no membership fails closed by name; member stays legacy", async () => {
    const { db } = await freshDb();
    await expect(resolveCallerIdentity({
      emdashUserId: "emdash-ghost-staff", role: 20, community, db,
      gateContextFn: gateStub,
    })).rejects.toMatchObject({ code: "IDENTITY_NOT_LINKED" });
    const member = await resolveCallerIdentity({
      emdashUserId: "emdash-legacy", role: 10, community, db,
      gateContextFn: gateStub,
    });
    expect(member.personId).toBe("emdash-legacy");
    expect(member.status).toBeNull();
  });

  test("owner check is explicit owner_user_id only, no earliest-admin fallback", async () => {
    const { db, member, setOwner } = await freshDb();
    member("person-admin", "admin@example.com", 50);
    const caller = {
      userId: "person-admin", personId: "person-admin",
      emdashUserId: "emdash-admin", role: 50,
    } as Caller;
    setOwner(null);
    expect(await isOwnerCaller(caller, db)).toBe(false);
    setOwner("person-admin");
    expect(await isOwnerCaller(caller, db)).toBe(true);
    setOwner("person-someone-else");
    expect(await isOwnerCaller(caller, db)).toBe(false);
  });
});

describe("site wiring (source-level)", () => {
  const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  test("middleware fills locals.viewer; resolver skips BA while flag off", () => {
    const middleware = src("src/middleware.ts");
    expect(middleware).toContain("resolveViewer");
    expect(middleware).toContain(".viewer = viewer");
    const siteIdentity = src("src/lib/identity.ts");
    expect(siteIdentity).toContain("memberAuthEnabled");
    expect(siteIdentity).toContain("getSession");
    expect(siteIdentity).toContain("personId");
    expect(siteIdentity).toContain("effectiveRole");
    expect(src("src/env.d.ts")).toContain("viewer?: MemberViewer");
  });
});
