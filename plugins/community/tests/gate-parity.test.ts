// Kontrak E gate parity: ONE gate answer (rules.resolveGate /
// resolveEffectiveGate / postGate / gateForResource) and every door
// agrees — feed/search SQL clause, email audience, MCP read guard,
// classroom chain (search/classroom resolveGate paths), composer
// category lock shape. Matrix: tier x level x status x door.
// Door rules modelled explicitly: author always opens own post
// (feed SQL, PostModal, MCP postAllowed all agree); overrides only
// exist for active members (gateContext empties them otherwise, feed
// SQL checks activeMember); email audience has no staff/override
// bypass (stricter, kept per Kontrak E §9).
// @ts-ignore bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  effectiveGate, effectiveGateAllows, gateForResource, gateTierRank,
  postGate, resolveEffectiveGate, resolveGate, type GateActor,
} from "../src/rules";
import { postGateSqlClause } from "../src/feed";
import { emailGateAllows } from "../src/email";
import { postAllowed, publicEvents, type Caller } from "../src/mcp/guard";

const GATE_TIERS = [null, "", "free", "member", "standard", "premium", "vip", "gold", "Premium"];
const LEVELS = [null, 0, 1, 5, 9, 12, -1];
interface Door { name: string; actor: GateActor; userId: string | null; author?: boolean }
const actor = (over: Partial<GateActor>): GateActor =>
  ({ loggedIn: true, activeMember: true, tier: "standard", level: 1, ...over });
const DOORS: Door[] = [
  { name: "visitor", userId: null, actor: actor({ loggedIn: false, activeMember: false }) },
  { name: "logged-in non-member", userId: "u", actor: actor({ activeMember: false }) },
  { name: "banned/left", userId: "u", actor: actor({ activeMember: false, tier: "vip", level: 9 }) },
  { name: "standard L1", userId: "u", actor: actor({}) },
  { name: "standard L5", userId: "u", actor: actor({ level: 5 }) },
  { name: "premium L1", userId: "u", actor: actor({ tier: "premium" }) },
  { name: "vip L9", userId: "u", actor: actor({ tier: "vip", level: 9 }) },
  { name: "active unknown tier", userId: "u", actor: actor({ tier: "gold", level: 5 }) },
  { name: "staff non-member", userId: "u", actor: actor({ activeMember: false, staff: true }) },
  { name: "override standard", userId: "ovr", actor: actor({ override: true }) },
  { name: "author standard", userId: "author", author: true, actor: actor({}) },
  { name: "author banned", userId: "author", author: true, actor: actor({ activeMember: false }) },
];
/** The one expected answer for a post door. */
const expectedPost = (post: any, door: Door): boolean =>
  !!door.author || resolveEffectiveGate(postGate(post), {
    ...door.actor,
    // Overrides do not exist for inactive members at any door.
    override: door.actor.override && door.actor.activeMember,
  }).allowed;

describe("Kontrak E feed/search SQL = resolveGate(postGate) matrix", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE community_posts (id TEXT, author_id TEXT, category_id TEXT,
             gate_tier TEXT, gate_level INTEGER);
           CREATE TABLE community_categories (id TEXT, gate_tier TEXT, gate_level INTEGER);
           CREATE TABLE community_overrides (user_id TEXT, resource_type TEXT, resource_id TEXT);`);
  const posts: any[] = [];
  const insCat = db.prepare("INSERT INTO community_categories VALUES (?,?,?)");
  const insPost = db.prepare("INSERT INTO community_posts VALUES (?,?,?,?,?)");
  let n = 0;
  for (const ct of GATE_TIERS) for (const cl of LEVELS) {
    const catId = `c${n++}`;
    insCat.run(catId, ct, cl);
    for (const pt of GATE_TIERS) for (const pl of LEVELS) {
      const id = `p${posts.length}`;
      insPost.run(id, "author", catId, pt, pl);
      posts.push({ id, gate_tier: pt, gate_level: pl,
        category_gate_tier: ct, category_gate_level: cl });
    }
  }
  // No category at all (LEFT JOIN nulls).
  for (const pt of GATE_TIERS) for (const pl of LEVELS) {
    const id = `p${posts.length}`;
    insPost.run(id, "author", null, pt, pl);
    posts.push({ id, gate_tier: pt, gate_level: pl,
      category_gate_tier: null, category_gate_level: null });
  }
  // Override holder: every post overridden, active check decides.
  const insOv = db.prepare("INSERT INTO community_overrides VALUES ('ovr','post',?)");
  for (const p of posts) insOv.run(p.id);

  test(`${posts.length} post/category combos x ${DOORS.length} doors agree`, () => {
    for (const door of DOORS) {
      const gate = postGateSqlClause({
        userId: door.userId, tier: door.actor.tier, level: door.actor.level,
        activeMember: door.actor.activeMember, staff: door.actor.staff,
      });
      const binds = gate.binds;
      const visible = new Set((db.query(
        `SELECT p.id FROM community_posts p
         LEFT JOIN community_categories c ON c.id = p.category_id
         WHERE ${gate.clause}`).all(...binds) as { id: string }[]).map((r) => r.id));
      const mismatches = posts.filter((p) => visible.has(p.id) !== expectedPost(p, door))
        .map((p) => `${door.name} post=${p.gate_tier}/${p.gate_level} cat=${p.category_gate_tier}/${p.category_gate_level}`);
      expect(mismatches).toEqual([]);
    }
  });

  test("H2 teaser classification = gate answer; default list excludes exactly the teasers", () => {
    // listPosts opt-in selects the clause as gate_allowed (full row
    // when 1, redacted teaser when 0); without the opt-in the same
    // clause is the WHERE filter, so locked rows never appear at
    // all (search/sitemap/llms/MCP default). Both forms must agree
    // with the one gate answer. Representative doors (visitor,
    // member tiers, staff, override, author); the full 12-door
    // matrix above already proves the WHERE form for every door.
    db.exec(`CREATE INDEX IF NOT EXISTS idx_test_overrides
             ON community_overrides(user_id, resource_type, resource_id)`);
    for (const door of DOORS.filter((d) => ["visitor", "standard L1",
      "premium L1", "vip L9", "staff non-member", "override standard",
      "author standard"].includes(d.name))) {
      const gate = postGateSqlClause({
        userId: door.userId, tier: door.actor.tier, level: door.actor.level,
        activeMember: door.actor.activeMember, staff: door.actor.staff,
      });
      const classified = new Map((db.query(
        `SELECT p.id, (${gate.clause}) AS gate_allowed FROM community_posts p
         LEFT JOIN community_categories c ON c.id = p.category_id`)
        .all(...gate.binds) as { id: string; gate_allowed: number }[])
        .map((r) => [r.id, r.gate_allowed === 1]));
      const visibleDefault = new Set((db.query(
        `SELECT p.id FROM community_posts p
         LEFT JOIN community_categories c ON c.id = p.category_id
         WHERE ${gate.clause}`).all(...gate.binds) as { id: string }[])
        .map((r) => r.id));
      const mismatches = posts.filter((p) =>
        classified.get(p.id) !== expectedPost(p, door)
        || visibleDefault.has(p.id) !== expectedPost(p, door))
        .map((p) => `${door.name} post=${p.gate_tier}/${p.gate_level} cat=${p.category_gate_tier}/${p.category_gate_level}`);
      expect(mismatches).toEqual([]);
    }
  });

  test("unknown stored tier is member, never free (stricter wins)", () => {
    expect(gateTierRank("gold")).toBe(gateTierRank("member"));
    expect(gateTierRank(null)).toBe(0);
    expect(gateTierRank("")).toBe(0);
    expect(postGate({ gate_tier: "gold" }).tier).toBe("member");
  });
});

describe("Kontrak E email audience = gate owner (active members)", () => {
  test("tier x level x member tier/level matrix", () => {
    for (const gt of GATE_TIERS) for (const gl of LEVELS)
      for (const mt of ["standard", "premium", "vip", "gold"])
        for (const ml of [1, 5, 9]) {
          const want = resolveEffectiveGate(
            gateForResource({ gate_tier: gt, gate_level: gl }),
            actor({ tier: mt, level: ml })).allowed;
          expect(emailGateAllows(gt, gl ?? 0, mt, ml)).toBe(want);
        }
  });
});

const caller = (door: Door, overrides = new Set<string>()): Caller => ({
  userId: door.userId ?? "u", personId: door.userId ?? "u",
  role: door.actor.staff ? 50 : 10, staff: !!door.actor.staff,
  community: { id: "sdq", slug: "sdq", name: "", description: "", visibility: "public",
    cover_url: "", join_mode: "open", moderation_default: "first_time",
    post_min_level: 0, comment_min_level: 0, leaderboard_min_level: 0,
    owner_user_id: null } as Caller["community"],
  status: door.actor.activeMember ? "active" : "left",
  activeMember: door.actor.activeMember,
  gate: { activeMember: door.actor.activeMember, tier: door.actor.tier as never,
    tier_expires_at: null, points: 0, level: door.actor.level,
    overrides, read_only: false, pending_tier: null, pending_starts_at: null },
});

describe("Kontrak E MCP doors = gate owner", () => {
  test("postAllowed matrix (author/staff/override modelled as doors)", () => {
    for (const door of DOORS) for (const pt of GATE_TIERS) for (const pl of LEVELS)
      for (const ct of [null, "premium", "gold"]) {
        const post: any = { id: "p1", author_id: "author", gate_tier: pt,
          gate_level: pl, category_gate_tier: ct, category_gate_level: 0 };
        const overrides = door.actor.override && door.actor.activeMember
          ? new Set(["post:p1"]) : new Set<string>();
        expect(postAllowed(post, caller(door, overrides))).toBe(expectedPost(post, door));
      }
  });
  test("publicEvents join_url only when gate owner allows", async () => {
    for (const door of DOORS) for (const gt of GATE_TIERS) for (const gl of LEVELS) {
      const event: any = { id: "e1", title: "Live", gate_tier: gt, gate_level: gl,
        join_url: "https://meet.example/secret" };
      const overrides = door.actor.override && door.actor.activeMember
        ? new Set(["event:e1"]) : new Set<string>();
      const [row] = await publicEvents([event], caller(door, overrides));
      const want = resolveEffectiveGate(gateForResource(event), {
        ...door.actor, override: door.actor.override && door.actor.activeMember,
      }).allowed;
      expect((row as any).allowed).toBe(want);
      expect("join_url" in row).toBe(want);
    }
  });
});

describe("Kontrak E classroom/search chain = effective gate answer", () => {
  test("resolveGate(chain) = resolveEffectiveGate(effectiveGate(chain))", () => {
    const nodes = GATE_TIERS.flatMap((t) => LEVELS.map((l) => [t, l] as const));
    for (const door of DOORS)
      for (const [ct, cl] of nodes) for (const mode of ["inherit", "custom"]) {
        const chain = [
          { gate_tier: ct, gate_level: cl, gate_mode: "custom" },
          { gate_tier: "premium", gate_level: 5, gate_mode: mode },
          { gate_tier: null, gate_level: 0, gate_mode: "inherit" },
        ];
        const a = resolveGate(chain as any, door.actor);
        const b = resolveEffectiveGate(effectiveGate(chain as any), door.actor);
        expect(b).toEqual(a);
        expect(effectiveGateAllows(a.gate, {
          tier: door.actor.tier, level: door.actor.level,
          staff: door.actor.staff, override: door.actor.override,
          activeMember: door.actor.activeMember,
        })).toBe(door.actor.loggedIn ? a.allowed : a.gate.tier === "free" && a.gate.level === 0);
      }
  });
});

describe("Kontrak E mirrors stay dead (inventory)", () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(astro|ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  };
  const files = [
    ...walk(new URL("../src/", import.meta.url).pathname),
    ...walk(new URL("../../../src/", import.meta.url).pathname),
  ].map((p) => ({ rel: relative(new URL("../../", import.meta.url).pathname, p),
    text: readFileSync(p, "utf8") }));
  test("no rank mirror, no canAccess, no audienceRank outside the owner", () => {
    const hits = files.filter((f) =>
      /\bTIER_RANK\b|audienceRank|export function canAccess\(/.test(f.text))
      .map((f) => f.rel);
    expect(hits).toEqual([]);
  });
  test("H2 lockedTeasers opt-in has exactly one caller: the feed page", () => {
    // Default-off is the contract: search/sitemap/llms/MCP stay
    // closed only while no other door passes the option.
    const hits = files.filter((f) => /\blockedTeasers\b/.test(f.text))
      .map((f) => f.rel.replaceAll("\\", "/"));
    expect(hits).toHaveLength(2);
    expect(hits.some((r) => r.endsWith("community/src/feed.ts"))).toBe(true);
    expect(hits.some((r) => r.endsWith("community/[slug]/index.astro"))).toBe(true);
  });
  test("no hand-built synthetic gate object outside rules.ts", () => {
    const hits = files
      .filter((f) => !f.rel.endsWith("community/src/rules.ts"))
      .filter((f) => /\[\{\s*gate_tier:\s*(gate|gateForResource)/.test(f.text))
      .map((f) => f.rel);
    expect(hits).toEqual([]);
  });
});

describe("Manage grant-picker answer = resolveGate (server, not browser)", () => {
  test("member_has_access is computed in manage-routes via resolveGate", () => {
    const routes = readFileSync(
      new URL("../src/manage-routes.ts", import.meta.url), "utf8");
    expect(routes.includes("member_has_access = resolveGate([course]")).toBe(true);
    expect(routes.includes("gateContext(i.user_id)")).toBe(true);
    const tab = readFileSync(
      new URL("../src/admin/MembersTab.tsx", import.meta.url), "utf8");
    expect(tab.includes("c.member_has_access === true")).toBe(true);
    expect(tab).not.toContain("tierRank(");
  });
  test("grace/pending/level/staff/override matrix matches classroom", () => {
    const courseRow = { gate_tier: "premium", gate_level: 3, gate_mode: "custom" };
    const member = (over: Partial<GateActor>): GateActor =>
      ({ loggedIn: true, activeMember: true, tier: "premium", level: 3, ...over });
    // Effective tier premium (grace or pending downgrade): opens.
    expect(resolveGate([courseRow], member({})).allowed).toBe(true);
    // Same tier below the level floor: closed, like classroom.
    expect(resolveGate([courseRow], member({ level: 1 })).allowed).toBe(false);
    // Staff and override open; inactive member does not.
    expect(resolveGate([courseRow], member({ tier: "standard", level: 1, staff: true })).allowed).toBe(true);
    expect(resolveGate([courseRow], member({ tier: "standard", level: 1, override: true })).allowed).toBe(true);
    expect(resolveGate([courseRow], member({ activeMember: false })).allowed).toBe(false);
  });
});

describe("Fase gate satu pintu: absent gate never overwrites stored gate", () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  test("event/quest update keeps stored gate when gate fields absent", () => {
    for (const f of ["events.ts", "gamification.ts"]) {
      const s = src(f);
      expect([
        "const gateSent = input.gate_tier !== undefined || input.gate_level !== undefined;",
        "gate_tier = CASE WHEN ? THEN ? ELSE gate_tier END",
        "gate_level = CASE WHEN ? THEN ? ELSE gate_level END",
      ].every((part) => s.includes(part))).toBe(true);
    }
  });
  test("manage-routes only gate-checks an explicitly sent gate", () => {
    const s = src("manage-routes.ts");
    // Course autosave without gate_tier is content save, not "member".
    expect(s.includes("const wantedGate = i.gate_tier === undefined ? null")).toBe(true);
    // Event + quest update without gate fields is not a gate change.
    expect(s.match(/gateChanged = gateSent && !!cur/g)).toHaveLength(2);
  });
});
