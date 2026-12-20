// C4/C5 inconsistency cleanup contracts (audit §3.6/§3.7/§3.10/§3.12/
// §3.13/§3.17/§3.19): one mention counter, notify dedupe, one queue
// definition, dead code gone, price_idr not writable, no derived
// benefit lines, comments FTS retired, MCP classroom search = web.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { readFileSync } from "fs";
import { countMentions } from "../src/rules";
import { countMentions as automodCountMentions } from "../src/automod";
import { derivedBenefits } from "../src/rules";
import { queueTargetsSql } from "../src/feed";
import {
  __resetSchemaReadyForTests, ensureSchema, SCHEMA_VERSION, type D1DatabaseLike,
} from "../src/schema";

const src = (p: string) => readFileSync(p, "utf8");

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

describe("countMentions: one implementation", () => {
  test("automod re-exports the rules counter (same function)", () => {
    expect(automodCountMentions).toBe(countMentions);
  });
  test("emails are not mentions; parenthesised mentions count", () => {
    expect(countMentions("@a @bb mail x@y.com @ccc")).toBe(3);
    expect(countMentions("hi (@ana) and @budi")).toBe(2);
    expect(countMentions("mail me a@b.com")).toBe(0);
    expect(countMentions("@.not-a-mention")).toBe(0);
  });
});

describe("dead code retired (zero production callers)", () => {
  test("names are gone from production sources", () => {
    const all = [
      "plugins/community/src/rules.ts", "plugins/community/src/tiers.ts",
      "plugins/community/src/feed.ts",
    ].map(src).join("\n");
    for (const name of ["initialStatus", "effectiveTier(", "stackedExpiry",
      "checkAccess", "dmAllowed", "isPrivateGate", "checkoutAllowed"])
      expect(all).not.toContain(name);
  });
});

describe("derivedBenefits: no dead lines format", () => {
  test("counts/names/levelGated only; planBenefitLines formats", () => {
    const b = derivedBenefits([
      { kind: "course", id: "c1", title: "Deep Work", gate_tier: "premium", gate_level: 0 },
    ]);
    expect(b.premium.counts.course).toBe(1);
    expect("lines" in b.premium).toBe(false);
  });
});

describe("price_idr: tier column no longer writable", () => {
  test("updateTier and PlansTab do not write it; offers still do", () => {
    const tiers = src("plugins/community/src/tiers.ts");
    expect(tiers).not.toContain("price_idr = COALESCE");
    expect(tiers).toContain("INSERT INTO community_tier_offers");
    expect(src("plugins/community/src/admin/PlansTab.tsx"))
      .not.toContain("price_idr: tier.price_idr");
  });
});

describe("notify dedupe (v32)", () => {
  test("wiring: INSERT OR IGNORE + stable keys on retryable paths", () => {
    const n = src("plugins/community/src/notifications.ts");
    expect(n).toContain("INSERT OR IGNORE INTO community_notifications");
    expect(n).toContain("dedupeKey");
    const pay = src("plugins/community/src/payment-adapter.ts");
    expect(pay).toContain("dedupeKey: `plan-active:${order.orderId}`");
    expect(pay).toContain("dedupeKey: `refund:${order.orderId}`");
    // Proof-reject can legitimately repeat per order: no dedupe key.
    expect(pay).not.toContain("proof-rejected:${order.orderId}` });");
  });

  test("schema: column + partial unique index; replay is a no-op", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    // Floor only: exact version is owned by schema.test.ts (mega P1).
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45);
    const cols = raw.query("PRAGMA table_info(community_notifications)").all() as any[];
    expect(cols.some((c) => c.name === "dedupe_key")).toBe(true);
    const ins = (id: string, user: string, key: string | null) =>
      raw.query(`INSERT OR IGNORE INTO community_notifications
        (id, community_id, user_id, actor_id, kind, text, href, read_at, created_at, dedupe_key)
        VALUES (?, 'sdq', ?, 'system', 'plan', 't', '/plans', NULL, '2026-12-16T00:00:00Z', ?)`)
        .run(id, user, key);
    ins("n1", "u1", "plan-active:o1");
    ins("n2", "u1", "plan-active:o1"); // fulfillment retry
    ins("n3", "u2", "plan-active:o1"); // same key, other member: allowed
    ins("n4", "u1", null);
    ins("n5", "u1", null); // keyless always inserts
    const rows = raw.query(
      "SELECT id FROM community_notifications ORDER BY id").all() as any[];
    expect(rows.map((r) => r.id)).toEqual(["n1", "n3", "n4", "n5"]);
  });
});

describe("comments FTS retired and dropped (D6 v33)", () => {
  test("fresh schema never creates it; legacy table + triggers dropped", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    const names = () => (raw.query(
      "SELECT type, name FROM sqlite_master WHERE name LIKE '%comments_fts%'").all() as any[]);
    expect(names()).toEqual([]);
    // Simulate a pre-v32 database: table + sync trigger exist.
    raw.query("CREATE VIRTUAL TABLE community_comments_fts USING fts5(comment_id UNINDEXED, body)").run();
    raw.query(`CREATE TRIGGER trg_comments_fts_insert AFTER INSERT ON community_comments BEGIN
      INSERT INTO community_comments_fts (comment_id, body) VALUES (new.id, new.body); END`).run();
    raw.query("UPDATE community_schema_meta SET value = '31' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    const after = names();
    expect(after).toEqual([]);
    // Kontrak I: the legacy-drop behaviour above (names() == [])
    // replaces the positive DROP string lock; absence stays.
    expect(src("plugins/community/src/schema.ts"))
      .not.toContain("CREATE VIRTUAL TABLE IF NOT EXISTS community_comments_fts");
  });
});

describe("queue count: one definition", () => {
  test("badge, total and page all read queueTargetsSql", () => {
    const feed = src("plugins/community/src/feed.ts");
    expect(feed.split("queueTargetsSql(").length - 1).toBeGreaterThanOrEqual(4);
  });
  test("fragment semantics: pending + reported-existing, deduped", () => {
    const raw = new Database(":memory:");
    raw.query(`CREATE TABLE community_posts (id TEXT, community_id TEXT, status TEXT,
      deleted_at TEXT, created_at TEXT, author_id TEXT, category_id TEXT)`).run();
    raw.query(`CREATE TABLE community_comments (id TEXT, community_id TEXT, status TEXT,
      deleted_at TEXT, created_at TEXT, author_id TEXT, post_id TEXT)`).run();
    raw.query(`CREATE TABLE community_reports (id TEXT, community_id TEXT, target_type TEXT,
      target_id TEXT, status TEXT, created_at TEXT)`).run();
    const post = (id: string, status: string, deleted: string | null = null) =>
      raw.query("INSERT INTO community_posts VALUES (?, 'sdq', ?, ?, '2026-12-16T00:00:00Z', 'a1', NULL)")
        .run(id, status, deleted);
    const report = (id: string, type: string, target: string) =>
      raw.query("INSERT INTO community_reports VALUES (?, 'sdq', ?, ?, 'open', '2026-12-16T00:00:00Z')")
        .run(id, type, target);
    post("p-pending", "pending");
    post("p-reported", "published");
    post("p-both", "pending");
    post("p-deleted", "published", "2026-12-16T00:00:00Z");
    post("p-clean", "published");
    raw.query(`INSERT INTO community_comments VALUES
      ('c-pending', 'sdq', 'pending', NULL, '2026-12-16T00:00:00Z', 'a2', 'p-clean')`).run();
    report("r1", "post", "p-reported");
    report("r2", "post", "p-both"); // pending AND reported: counts once
    report("r3", "post", "p-deleted"); // deleted target: excluded
    report("r4", "post", "p-missing"); // missing target: excluded
    const row = raw.query(
      `SELECT COUNT(*) AS n FROM (SELECT kind, id FROM (${queueTargetsSql()}) GROUP BY kind, id)`,
    ).get("sdq", "sdq", "sdq") as any;
    expect(row.n).toBe(4); // p-pending, p-reported, p-both, c-pending
  });
});

describe("MCP classroom search reuses web search", () => {
  test("member-read calls searchCourses, no in-memory substring filter", () => {
    const m = src("plugins/community/src/mcp/member-read.ts");
    expect(m).toContain("searchCourses(c.userId, q, page, 20)"); // page from MCP input, not fixed page 1
    expect(m).not.toContain("const needle");
  });
});

describe("D6 v33 destructive migration (legacy DB parity)", () => {
  test("backfills gate/body_pt/offer counts, then drops mirror columns + FTS", async () => {
    const raw = new Database(":memory:");
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw)); // fresh v33 shape
    // Re-create the pre-v33 mirror columns + legacy rows, roll version back.
    raw.query("ALTER TABLE community_courses ADD COLUMN required_tier TEXT NOT NULL DEFAULT 'standard'").run();
    raw.query("ALTER TABLE community_quests ADD COLUMN required_tier TEXT NOT NULL DEFAULT 'standard'").run();
    raw.query("ALTER TABLE community_events ADD COLUMN required_tier TEXT NOT NULL DEFAULT 'standard'").run();
    raw.query("ALTER TABLE community_lessons ADD COLUMN body_json TEXT NOT NULL DEFAULT ''").run();
    raw.query("ALTER TABLE community_tiers ADD COLUMN price_idr INTEGER NOT NULL DEFAULT 0").run();
    raw.query("CREATE VIRTUAL TABLE community_comments_fts USING fts5(comment_id UNINDEXED, body)").run();
    const now = "2026-12-16T00:00:00Z";
    raw.query(`INSERT INTO community_courses (id, community_id, title, required_tier, gate_tier, created_at)
      VALUES ('c-prem', 'sdq', 'Premium course', 'premium', NULL, ?),
             ('c-std', 'sdq', 'Standard course', 'standard', NULL, ?),
             ('c-free', 'sdq', 'Free course', 'vip', 'free', ?)`).run(now, now, now);
    raw.query(`INSERT INTO community_quests (id, community_id, title, required_tier, gate_tier, created_at, updated_at)
      VALUES ('q-vip', 'sdq', 'VIP quest', 'vip', NULL, ?, ?)`).run(now, now);
    raw.query(`INSERT INTO community_events (id, community_id, title, starts_at, ends_at, required_tier, gate_tier, created_at, updated_at)
      VALUES ('e-prem', 'sdq', 'Premium event', ?, ?, 'premium', NULL, ?, ?)`).run(now, now, now, now);
    const tiptap = JSON.stringify({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "Legacy lesson body" }] }] });
    raw.query(`INSERT INTO community_lessons (id, community_id, course_id, title, body, body_pt, body_json, created_at)
      VALUES ('l1', 'sdq', 'c-prem', 'Lesson', '', '', ?, ?),
             ('l2', 'sdq', 'c-prem', 'Plain lesson', 'Plain only', '', '', ?)`).run(tiptap, now, now);
    raw.query("UPDATE community_tiers SET price_idr = 499000 WHERE slot = 'premium'").run();
    raw.query("UPDATE community_schema_meta SET value = '32' WHERE key = 'schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(d1(raw));
    // Floor only: exact version is owned by schema.test.ts (mega P1).
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45);
    const gate = (table: string, id: string) =>
      (raw.query(`SELECT gate_tier FROM ${table} WHERE id = ?`).get(id) as any).gate_tier;
    expect(gate("community_courses", "c-prem")).toBe("premium");
    expect(gate("community_courses", "c-std")).toBe("member");
    expect(gate("community_courses", "c-free")).toBe("free"); // canonical gate wins
    expect(gate("community_quests", "q-vip")).toBe("vip");
    expect(gate("community_events", "e-prem")).toBe("premium");
    const lessons = raw.query(
      "SELECT id, body_pt FROM community_lessons ORDER BY id").all() as any[];
    expect(lessons).toHaveLength(2);
    expect(lessons.every((l) => l.body_pt.includes("Legacy lesson body")
      || l.body_pt.includes("Plain only"))).toBe(true);
    const offer = raw.query(
      "SELECT price_idr FROM community_tier_offers WHERE id = 'sdq:premium:lifetime'").get() as any;
    expect(offer?.price_idr).toBe(499000);
    for (const [table, column] of [
      ["community_courses", "required_tier"], ["community_quests", "required_tier"],
      ["community_events", "required_tier"], ["community_lessons", "body_json"],
      ["community_tiers", "price_idr"],
    ]) {
      const cols = raw.query(`PRAGMA table_info(${table})`).all() as any[];
      expect(cols.some((c) => c.name === column)).toBe(false);
    }
    const fts = raw.query(
      "SELECT name FROM sqlite_master WHERE name LIKE '%comments_fts%'").all() as any[];
    expect(fts).toEqual([]);
  });
});
