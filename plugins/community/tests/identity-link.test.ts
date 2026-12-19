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
  ensureBetterAuthPerson, findIdentityLink, hasUnlinkedTeamIdentity,
  linkBetterAuthVerifiedEmail, linkBothSessions, ownerApprovedLink,
  personIdForBetterAuth, personIdForEmDash, provisionExistingEmDashLinks,
  resolvePerson,
} from "../src/identity";
import {
  assertActivatableEmail, joinCommunity, reactivateIfLeft,
  type MembershipGateResult,
} from "../src/store";
import { canPaymentDesk, canPaymentRefund, isModeratorActor } from "../src/admin-team";
import { isOwnerPerson } from "../src/capability";
import { manageRoleLabel } from "../src/manage-nav";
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
        __exec: () => db.query(query).run(...binds),
      };
      return stmt;
    },
    // D1 batch = one transaction, all-or-nothing (Stage 9 slice 1).
    batch: async (statements: any[]) => {
      const runAll = db.transaction(() =>
        statements.map((s) => ({ meta: { changes: s.__exec().changes } })));
      return runAll();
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
  const member = (userId: string, email: string, _staffRole = 0, status = "active") =>
    raw.query(`INSERT INTO community_memberships
      (id, community_id, user_id, email, status, joined_at)
      VALUES (?, 'sdq', ?, ?, ?, ?)`)
      .run(`sdq:${userId}`, userId, email, status, now());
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

describe("schema v38 identity + mcp token tables", () => {
  test("links + auth audit + mcp token tables exist, version stamped 41", async () => {
    const { raw } = await freshDb();
    expect(SCHEMA_VERSION).toBe(41);
    const tables = (raw.query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'community_%'",
    ).all() as any[]).map((r) => r.name);
    expect(tables).toContain("community_identity_links");
    expect(tables).toContain("community_auth_audit");
    expect(tables).toContain("community_mcp_tokens");
    const version = raw.query(
      "SELECT value FROM community_schema_meta WHERE key = 'schema_version'",
    ).get() as any;
    expect(version.value).toBe("41");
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
    // v41: two ACTIVE rows per email are impossible now; ambiguity
    // survives via a non-active twin (left/banned/pending).
    member("emdash-b", "DUP@example.com", 10, "left");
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


describe("Stage 2 §3.2: ceremony menyatukan dua person bermembership", () => {
  // Exact staging shape 18 Dec: owner EmDash person (role 50,
  // membership) + separate Better Auth person (Standard membership,
  // link 'created'). Email alone must NOT lift; both-sessions must.
  test("owner BA ter-link: Manage Owner, tier tidak turun, satu membership hidup", async () => {
    const { raw, db, member, emdashUser, setOwner, auditEvents } = await freshDb();
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    expect(ba.personId).not.toBe("emdash-owner"); // email saja tidak mengangkat
    member(ba.personId, "", 10); // pre-ceremony shadow row (v41)
    raw.query(`UPDATE community_memberships
      SET tier = 'premium', tier_expires_at = '2027-01-01T00:00:00Z',
          points_total = 40 WHERE user_id = ?`).run(ba.personId);
    expect(await hasUnlinkedTeamIdentity("owner@example.com", ba.personId, db)).toBe(true);
    const before = await resolvePerson({ baUser: { id: "ba-owner" } }, db);
    expect(before?.staff).toBeNull();

    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db);
    expect(linked.personId).toBe("emdash-owner"); // person owner yang hidup

    // BA-only session (no EmDash session): owner everywhere.
    const viewer = await resolvePerson(
      { baUser: { id: "ba-owner", email: "owner@example.com" } }, db);
    expect(viewer?.personId).toBe("emdash-owner");
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-owner", role: 50 });
    const actor = {
      userId: viewer!.personId, role: viewer!.effectiveRole,
      isOwner: isOwnerPerson(viewer!.personId, "emdash-owner"),
      moderatorCategories: [] as string[],
    };
    expect(actor.isOwner).toBe(true);
    expect(isModeratorActor(actor)).toBe(true); // Manage terbuka
    expect(manageRoleLabel({ ...actor, categoryLabels: [] })).toBe("Owner");
    expect(canPaymentDesk(actor)).toBe(true);
    expect(canPaymentRefund(actor)).toBe(true); // refund owner bisa
    expect(await hasUnlinkedTeamIdentity("owner@example.com", viewer!.personId, db)).toBe(false);

    const rows = raw.query(`SELECT user_id, status, tier, tier_expires_at, points_total
      FROM community_memberships ORDER BY user_id`).all() as any[];
    const alive = rows.filter((r) => r.status === "active");
    expect(alive).toHaveLength(1);
    expect(alive[0]).toMatchObject({
      user_id: "emdash-owner", tier: "premium", // plan BA tidak turun
      tier_expires_at: "2027-01-01T00:00:00Z", points_total: 40,
    });
    expect(rows.find((r) => r.user_id === ba.personId)?.status).toBe("merged");
    expect((await findIdentityLink("better-auth", "ba-owner", db))?.link_method)
      .toBe("both-sessions");
    expect(auditEvents()).toContain("identity.merged:merge:both-sessions");
    // Idempotent: ceremony ulang tidak merusak.
    expect((await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db)).personId).toBe("emdash-owner");
  });

  test("hello staff bermembership dua-duanya: masuk Manage staff, refund ditolak", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    emdashUser("emdash-hello", "hello@example.com", 30);
    member("emdash-hello", "hello@example.com", 30);
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-hello", email: "hello@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10); // pre-ceremony shadow row (v41)
    raw.query("UPDATE community_memberships SET tier = 'vip' WHERE user_id = ?")
      .run(ba.personId);

    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-hello", email: "hello@example.com", role: 30 },
      baUser: { id: "ba-hello", email: "hello@example.com" },
    }, db);
    expect(linked.personId).toBe("emdash-hello");
    const viewer = await resolvePerson({ baUser: { id: "ba-hello" } }, db);
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-hello", role: 30 });
    const actor = {
      userId: viewer!.personId, role: viewer!.effectiveRole,
      isOwner: isOwnerPerson(viewer!.personId, "emdash-owner"),
      moderatorCategories: [] as string[],
    };
    expect(isModeratorActor(actor)).toBe(true); // Manage staff terbuka
    expect(manageRoleLabel({ ...actor, categoryLabels: [] })).toBe("Staff");
    expect(canPaymentDesk(actor)).toBe(true); // mark-paid bisa
    expect(canPaymentRefund(actor)).toBe(false); // refund staff ditolak
    const alive = raw.query(`SELECT tier FROM community_memberships
      WHERE status = 'active' AND user_id = 'emdash-hello'`).get() as any;
    expect(alive.tier).toBe("vip"); // tier tidak turun
  });

  test("owner-approved menyatukan person BA bermembership; owner tidak terlipat pergi", async () => {
    const { db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10); // pre-ceremony shadow row (v41)
    const linked = await ownerApprovedLink({
      actorPersonId: "emdash-owner", personId: "emdash-owner",
      provider: "better-auth", providerUserId: "ba-owner",
      email: "owner@example.com",
    }, db);
    expect(linked.personId).toBe("emdash-owner");
    expect(await personIdForBetterAuth("ba-owner", db)).toBe("emdash-owner");
    const viewer = await resolvePerson({ baUser: { id: "ba-owner" } }, db);
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-owner", role: 50 });
    // Folding the owner person into someone else is refused.
    await expect(ownerApprovedLink({
      actorPersonId: "emdash-owner", personId: "person-intruder",
      provider: "emdash", providerUserId: "emdash-owner",
    }, db)).rejects.toMatchObject({ code: "IDENTITY_LINK_CONFLICT" });
    expect(await personIdForEmDash("emdash-owner", db)).toBe("emdash-owner");
  });

  test("merge bukan jalan lolos ban; member biasa bukan tim belum-ter-link", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-staff", "staff@example.com", 30);
    member("emdash-staff", "staff@example.com", 30);
    setOwner("emdash-staff");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-staff", email: "staff@example.com", emailVerified: true }, db);
    member(ba.personId, "staff@example.com", 10, "banned");
    await linkBothSessions({
      emdashUser: { id: "emdash-staff", email: "staff@example.com", role: 30 },
      baUser: { id: "ba-staff", email: "staff@example.com" },
    }, db);
    const row = raw.query(`SELECT status FROM community_memberships
      WHERE user_id = 'emdash-staff'`).get() as any;
    expect(row.status).toBe("banned");
    expect(await hasUnlinkedTeamIdentity("member@example.com", "person-x", db)).toBe(false);
    expect(await hasUnlinkedTeamIdentity("", "person-x", db)).toBe(false);
  });

  test("hint via app book: staff tanpa membership iya; non-staff/disabled/demote tidak", async () => {
    // A0 seam: hint lookup reads community_identity_links, staff-ness
    // verified live by id — never EmDash core by email.
    const { raw, db, member, emdashUser } = await freshDb();
    emdashUser("emdash-hello", "hello@example.com", 30); // no membership
    emdashUser("emdash-sub", "sub@example.com", 10);
    member("emdash-sub", "sub@example.com", 10);
    // Owner shape before provisioning ever ran: membership alone hints.
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    expect(await hasUnlinkedTeamIdentity("owner@example.com", "person-ba", db)).toBe(true);
    await provisionExistingEmDashLinks(db);
    expect(await hasUnlinkedTeamIdentity("hello@example.com", "person-ba", db)).toBe(true);
    expect(await hasUnlinkedTeamIdentity("sub@example.com", "person-ba", db)).toBe(false);
    // Same person already: no hint.
    expect(await hasUnlinkedTeamIdentity("hello@example.com", "emdash-hello", db)).toBe(false);
    // Disabled or demoted live: hint stops at once.
    raw.query("UPDATE users SET disabled = 1 WHERE id = 'emdash-hello'").run();
    expect(await hasUnlinkedTeamIdentity("hello@example.com", "person-ba", db)).toBe(false);
    raw.query("UPDATE users SET disabled = 0, role = 10 WHERE id = 'emdash-hello'").run();
    expect(await hasUnlinkedTeamIdentity("hello@example.com", "person-ba", db)).toBe(false);
  });
});

describe("Stage 9 slice 1: satu email, satu membership aktif (v41)", () => {
  const openGate = (owner: string | null = null): MembershipGateResult => ({
    status: null, blocked: false,
    snapshot: {
      visibility: "public", join_mode: "open", owner_user_id: owner,
      status: null, ban_kind: null, profile_avatar: null, has_profile: 0,
    },
  });

  test("index menolak aktif kedua se-email (beda kapital), email kosong + non-aktif sah", async () => {
    const { raw, member } = await freshDb();
    const idx = raw.query(
      `SELECT sql FROM sqlite_master WHERE type = 'index'
        AND name = 'idx_community_memberships_one_active_email'`).get() as any;
    expect(idx?.sql).toContain("lower(email)");
    expect(idx?.sql).toContain("status = 'active'");
    member("person-a", "Sama@Example.com");
    expect(() => member("person-b", "sama@example.COM")).toThrow();
    member("person-c", ""); // shadow rows never collide
    member("person-d", "");
    member("person-e", "sama@example.com", 10, "left"); // history stays legal
    member("person-f", "sama@example.com", 10, "banned");
    member("person-g", "sama@example.com", 10, "merged");
  });

  test("migrasi v41: dedupe dulu, approval lama drop, index lahir, versi 41", async () => {
    const { raw, db, member, setOwner } = await freshDb();
    // Recreate the pre-v41 world: no index, duplicate actives,
    // the old approval table, schema_version back at 40.
    raw.query("DROP INDEX idx_community_memberships_one_active_email").run();
    raw.query(`CREATE TABLE community_mcp_approval_requests
      (id TEXT PRIMARY KEY, status TEXT)`).run();
    member("emdash-owner", "owner@example.com", 50);
    member("ba-person", "Owner@Example.com", 10);
    setOwner("emdash-owner");
    raw.query(
      "UPDATE community_schema_meta SET value = '40' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const rows = raw.query(
      "SELECT user_id, status FROM community_memberships ORDER BY user_id").all() as any[];
    expect(rows).toEqual([
      { user_id: "ba-person", status: "merged" },
      { user_id: "emdash-owner", status: "active" }, // owner survives
    ]);
    expect(raw.query(
      `SELECT name FROM sqlite_master
        WHERE name = 'community_mcp_approval_requests'`).get()).toBeNull();
    expect(raw.query(
      `SELECT name FROM sqlite_master WHERE type = 'index'
        AND name = 'idx_community_memberships_one_active_email'`).get()).not.toBeNull();
    expect((raw.query(
      "SELECT value FROM community_schema_meta WHERE key = 'schema_version'")
      .get() as any).value).toBe("41");
  });

  test("sign-in email owner pre-ceremony: member biasa shadow, tanpa hak owner, ceremony menyatukan", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    expect(ba.personId).not.toBe("emdash-owner");
    // The real join door, not a fixture insert.
    const status = await joinCommunity("sdq",
      { id: ba.personId, email: "Owner@Example.com", name: "Owner", role: 10 },
      {}, openGate("emdash-owner"), db);
    expect(status).toBe("active"); // masuk sebagai member biasa
    const shadow = raw.query(
      "SELECT email, status, tier FROM community_memberships WHERE user_id = ?")
      .get(ba.personId) as any;
    expect(shadow).toMatchObject({ email: "", status: "active", tier: "standard" });
    const before = await resolvePerson(
      { baUser: { id: "ba-owner", email: "owner@example.com" } }, db);
    expect(before?.staff).toBeNull(); // hak owner tidak bocor dari email
    expect(before?.effectiveRole).toBe(10);
    // Ceremony: satu kartu aktif, badge Owner (ulang bukti PR #259
    // di atas pagar baru).
    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db);
    expect(linked.personId).toBe("emdash-owner");
    const alive = raw.query(
      "SELECT user_id, email FROM community_memberships WHERE status = 'active'")
      .all() as any[];
    expect(alive).toEqual([{ user_id: "emdash-owner", email: "owner@example.com" }]);
    const viewer = await resolvePerson(
      { baUser: { id: "ba-owner", email: "owner@example.com" } }, db);
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-owner", role: 50 });
    expect(manageRoleLabel({
      userId: viewer!.personId, role: viewer!.effectiveRole, isOwner: true,
      moderatorCategories: [], categoryLabels: [],
    } as any)).toBe("Owner");
  });

  test("ban-escape tertutup: email banned ditolak di pintu join, merge tetap banned", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-staff", "staff@example.com", 30);
    member("emdash-staff", "staff@example.com", 30, "banned");
    setOwner("emdash-staff");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-staff", email: "staff@example.com", emailVerified: true }, db);
    // Staff candidate refused by email-link; join door must not
    // mint a fresh active shadow around the ban.
    const status = await joinCommunity("sdq",
      { id: ba.personId, email: "staff@example.com", role: 10 },
      {}, openGate("emdash-staff"), db);
    expect(status).toBe("banned");
    expect(raw.query(
      "SELECT COUNT(*) AS n FROM community_memberships WHERE user_id = ?")
      .get(ba.personId)).toMatchObject({ n: 0 });
    // Ceremony after that: ban survives the merge.
    await linkBothSessions({
      emdashUser: { id: "emdash-staff", email: "staff@example.com", role: 30 },
      baUser: { id: "ba-staff", email: "staff@example.com" },
    }, db);
    expect((raw.query(
      "SELECT status FROM community_memberships WHERE user_id = 'emdash-staff'")
      .get() as any).status).toBe("banned");
  });

  test("merge crash di tengah (sumber sudah merged, link belum pindah) rerun bersih", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50, "left");
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10);
    raw.query(`UPDATE community_memberships
      SET tier = 'vip', points_total = 99, status = 'merged'
      WHERE user_id = ?`).run(ba.personId); // crash point simulated
    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db);
    expect(linked.personId).toBe("emdash-owner");
    const row = raw.query(
      `SELECT status, tier, points_total FROM community_memberships
        WHERE user_id = 'emdash-owner'`).get() as any;
    // Active-ness + plan + counters survive the interrupted merge.
    expect(row).toMatchObject({ status: "active", tier: "vip", points_total: 99 });
    expect(await personIdForBetterAuth("ba-owner", db)).toBe("emdash-owner");
  });

  test("reactivateIfLeft: sah tanpa kembaran, ditolak jujur bila aktif/banned se-email", async () => {
    const { raw, db, member } = await freshDb();
    member("person-left", "left@example.com", 10, "left");
    expect(await reactivateIfLeft("person-left", db)).toBe(true);
    expect((raw.query(
      "SELECT status FROM community_memberships WHERE user_id = 'person-left'")
      .get() as any).status).toBe("active");
    member("person-left2", "twin@example.com", 10, "left");
    member("person-active", "Twin@Example.com", 10, "active");
    expect(await reactivateIfLeft("person-left2", db)).toBe(false);
    expect((raw.query(
      "SELECT status FROM community_memberships WHERE user_id = 'person-left2'")
      .get() as any).status).toBe("left");
    member("person-left3", "ban-twin@example.com", 10, "left");
    member("person-banned", "ban-twin@example.com", 10, "banned");
    expect(await reactivateIfLeft("person-left3", db)).toBe(false);
  });

  test("assertActivatableEmail: unban shadow ditolak bila kembaran aktif/banned", async () => {
    const { db, member } = await freshDb();
    member("person-shadow", "", 10, "banned"); // blank email: no clash
    await expect(assertActivatableEmail(db, "sdq", "person-shadow", "")).resolves.toBeUndefined();
    member("person-banned2", "dup@example.com", 10, "banned");
    member("person-active2", "dup@example.com", 10, "active");
    await expect(assertActivatableEmail(db, "sdq", "person-banned2", "dup@example.com"))
      .rejects.toThrow(/already uses this email/);
  });
});

describe("site wiring (source-level)", () => {
  const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  test("middleware fills locals.viewer; resolver skips BA while flag off", () => {
    const middleware = src("src/middleware.ts");
    expect(middleware).toContain("resolveViewer");
    expect(middleware).toContain(".viewer = viewer");
    const siteIdentity = src("src/lib/identity.ts");
    // Kontrak I: flag behaviour is member-auth-spike.test.ts;
    // personId/effectiveRole shape is resolveViewer behaviour in
    // manage-viewer-gate.test.ts. Only the BA session lookup wiring
    // (no behaviour door without a Workers env) stays a lock.
    expect(siteIdentity).toContain("getSession");
    expect(src("src/env.d.ts")).toContain("viewer?: MemberViewer");
  });
});

describe("session mismatch (Tahap 2: member door wins)", () => {
  test("different EmDash admin beside member session never becomes community identity", async () => {
    const { db, member, emdashUser } = await freshDb();
    member("person-member", "member@example.com");
    emdashUser("emdash-admin", "admin@example.com", 50);
    await provisionExistingEmDashLinks(db);
    await linkBetterAuthVerifiedEmail(
      { id: "ba-m", email: "member@example.com", emailVerified: true }, db);
    const viewer = await resolvePerson({
      emdashUser: { id: "emdash-admin", email: "admin@example.com", role: 50 },
      baUser: { id: "ba-m", email: "member@example.com" },
    }, db);
    expect(viewer?.personId).toBe("person-member");
    expect(viewer?.staff).toBeNull();
    expect(viewer?.effectiveRole).toBe(10);
  });
});

describe("ceremony production shape: stale link email + owner third person", () => {
  test("one stale email_at_link does not veto same-email both sessions; merge to owner", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    // Production shape: the EmDash door account was linked when its
    // recorded email was another address (data repair / email
    // change); both LIVE sessions now carry the owner email and the
    // BA link matches it. email_at_link is history, not authority.
    emdashUser("emdash-owner", "owner@example.com", 50);
    member("emdash-owner", "owner@example.com", 50);
    setOwner("emdash-owner");
    await provisionExistingEmDashLinks(db);
    raw.query(`UPDATE community_identity_links
      SET email_at_link = 'old-address@example.com'
      WHERE provider = 'emdash' AND provider_user_id = 'emdash-owner'`).run();
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10);
    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db);
    expect(linked.personId).toBe("emdash-owner");
    const viewer = await resolvePerson({ baUser: { id: "ba-owner" } }, db);
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-owner", role: 50 });
    // Stale history is refreshed to the proven live email.
    expect((await findIdentityLink("emdash", "emdash-owner", db))?.email_at_link)
      .toBe("owner@example.com");
  });

  test("owner is a third person: both door persons fold into owner, placeholder link yields", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    // Owner membership/person exists apart from both door accounts
    // (bootstrap placeholder emdash link provider = person id),
    // EmDash staff account and BA member are separate persons,
    // all three carry the same email.
    member("person-owner", "owner@example.com", 50);
    setOwner("person-owner");
    emdashUser("emdash-owner", "owner@example.com", 50);
    await provisionExistingEmDashLinks(db);
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10);
    const linked = await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db);
    expect(linked.personId).toBe("person-owner");
    expect(await personIdForEmDash("emdash-owner", db)).toBe("person-owner");
    expect(await personIdForBetterAuth("ba-owner", db)).toBe("person-owner");
    // Placeholder self-link is gone; exactly the two real doors remain.
    const links = raw.query(`SELECT provider, provider_user_id
      FROM community_identity_links WHERE person_id = 'person-owner'
      ORDER BY provider`).all() as any[];
    expect(links).toEqual([
      { provider: "better-auth", provider_user_id: "ba-owner" },
      { provider: "emdash", provider_user_id: "emdash-owner" },
    ]);
    const alive = raw.query(`SELECT user_id, email FROM community_memberships
      WHERE status = 'active'`).all() as any[];
    expect(alive).toEqual([{ user_id: "person-owner", email: "owner@example.com" }]);
    const viewer = await resolvePerson({ baUser: { id: "ba-owner" } }, db);
    expect(viewer?.personId).toBe("person-owner");
    expect(viewer?.staff).toEqual({ emdashUserId: "emdash-owner", role: 50 });
    // Idempotent rerun.
    expect((await linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db)).personId).toBe("person-owner");
  });

  test("real second account on a door still refuses (no silent takeover)", async () => {
    const { raw, db, member, emdashUser, setOwner } = await freshDb();
    member("person-owner", "owner@example.com", 50);
    setOwner("person-owner");
    emdashUser("emdash-owner", "owner@example.com", 50);
    await provisionExistingEmDashLinks(db);
    // Owner person already ceremony-linked to a DIFFERENT real
    // EmDash account; a new EmDash session must not displace it.
    raw.query(`DELETE FROM community_identity_links
      WHERE person_id = 'person-owner' AND provider = 'emdash'`).run();
    raw.query(`INSERT INTO community_identity_links
      (person_id, provider, provider_user_id, email_at_link, link_method, created_at)
      VALUES ('person-owner', 'emdash', 'emdash-other', 'owner@example.com',
              'both-sessions', ?)`).run(now());
    const ba = await ensureBetterAuthPerson(
      { id: "ba-owner", email: "owner@example.com", emailVerified: true }, db);
    member(ba.personId, "", 10);
    await expect(linkBothSessions({
      emdashUser: { id: "emdash-owner", email: "owner@example.com", role: 50 },
      baUser: { id: "ba-owner", email: "owner@example.com" },
    }, db)).rejects.toMatchObject({ code: "IDENTITY_PERSON_CONFLICT" });
    expect(await personIdForEmDash("emdash-other", db)).toBe("person-owner");
  });
});
