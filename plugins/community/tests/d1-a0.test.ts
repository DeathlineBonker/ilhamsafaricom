// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { RETENTION_BATCH, RETENTION_DAYS, retentionCutoff } from "../src/retention";

/**
 * A0 (D1 architecture contract 2026-12-16): one D1 now, at most two
 * books later (EmDash core + app). These guards keep that future split
 * cheap and the single thread healthy:
 *  - DB access only through the two getDb() doors (seam)
 *  - no JOIN into EmDash core tables from community/payment
 *  - hot-path query-site ceilings (budget: raising one needs a reason)
 *  - retention numbers + bounded batches + ledgers untouched
 *  - email inbox DDL exists in the repo (fresh DB must ingest)
 */
const read = (p: string) => readFileSync(p, "utf8");
const tsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []);

describe("A0 seam: two getDb doors only", () => {
  test("env.DB appears only in community store.ts and payment orders.ts", () => {
    const hits = [...tsFiles("plugins/community/src"), ...tsFiles("plugins/payment/src")]
      .filter((f) => read(f).includes("env.DB"));
    // Named exception (kontrak tulang cron/email §3.1): each plugin.ts
    // boot self-heal upserts its one row in EmDash's CORE cron table
    // (_emdash_cron_tasks) because EmDash has no boot hook and
    // plugin:activate fires only on first install. That is the core
    // book, not app data — it must not go through the app getDb doors
    // (and payment's door is unexported). No other env.DB anywhere.
    expect(hits.sort()).toEqual([
      "plugins/community/src/plugin.ts",
      "plugins/community/src/store.ts",
      "plugins/payment/src/orders.ts",
      "plugins/payment/src/plugin.ts",
    ]);
  });
  test("no JOIN/FROM into EmDash core tables", () => {
    for (const f of [...tsFiles("plugins/community/src"), ...tsFiles("plugins/payment/src")]) {
      const src = read(f);
      // Contract-backed exception (Better Auth §5.4 + Kontrak D):
      // identity.ts reads EmDash users read-only in exactly four
      // named places — live role/disabled BY ID (linked staff row +
      // liveEmDashRoleForPerson), the live staff roster
      // (liveStaffRoles: users by role, then identity links by
      // chunked IN), and staff provisioning. Verified email never
      // looks up EmDash users (Henry 2026-12-17: two user systems,
      // not mixed). No JOIN into core, no write, no other core
      // table, nowhere else.
      if (f === "plugins/community/src/identity.ts") {
        expect(src.match(/\bFROM\s+users\b/gi) ?? []).toHaveLength(4);
        // Two by-id reads, one roster read, one provisioning read —
        // together they account for every FROM users above.
        expect(src.match(/SELECT role, disabled FROM users WHERE id = \?/g) ?? [])
          .toHaveLength(2);
        expect(src).toContain("SELECT id, role FROM users");
        expect(src).toContain('FROM users WHERE ${staffRoleSql("role")}');
        expect(src).not.toMatch(/FROM users\s+WHERE[^`]*lower\(email\)/i);
        expect(src).not.toMatch(/\bJOIN\s+(users|content_entries|_plugin_storage|_emdash\w*)\b/i);
        expect(src).not.toMatch(/\b(FROM|JOIN)\s+(content_entries|_plugin_storage|_emdash\w*)\b/i);
        expect(src).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+users\b/i);
        continue;
      }
      expect(src, f).not.toMatch(/\b(JOIN|FROM)\s+(users|content_entries|_plugin_storage|_emdash\w*)\b/i);
    }
  });
});

describe("A0 query budget: hot-path prepare() ceilings", () => {
  // Measured 2026-12-16. A ceiling is a budget, not a target: raising
  // one means the page got heavier on the single D1 thread — justify
  // in the PR or fold queries instead.
  const ceilings: Record<string, number> = {
    "plugins/community/src/feed.ts": 83,
    "plugins/community/src/classroom.ts": 65,
    "plugins/community/src/store.ts": 43,
    "plugins/community/src/members.ts": 26,
    "plugins/community/src/tiers.ts": 23,
  };
  for (const [file, ceiling] of Object.entries(ceilings)) {
    test(`${file} <= ${ceiling} prepare sites`, () => {
      const count = (read(file).match(/\.prepare\(/g) ?? []).length;
      expect(count).toBeLessThanOrEqual(ceiling);
    });
  }
});

describe("A0 retention", () => {
  test("approved numbers, bounded batch", () => {
    expect(RETENTION_DAYS).toEqual({ sentOutbox: 90, readNotifications: 180, adminLog: 365, identitySignals: 365 });
    expect(RETENTION_BATCH).toBeLessThanOrEqual(500);
    expect(retentionCutoff(new Date("2026-12-16T00:00:00Z"), 90)).toBe("2026-09-17T00:00:00.000Z");
  });
  test("only disposable rows pruned; ledgers untouched", () => {
    const src = read("plugins/community/src/retention.ts");
    expect(src).toContain("status = 'sent'");
    expect(src).toContain("read_at IS NOT NULL");
    for (const ledger of ["point_events", "entitlement_grants", "payment_orders", "payment_audit_log"])
      expect(src).not.toContain(`DELETE FROM ${ledger}`);
    const pay = read("plugins/payment/src/email.ts");
    expect(pay).toContain("sweepCashierEmailRetention");
    expect(pay).not.toContain("DELETE FROM payment_audit_log");
  });
  test("retention indexes in schema v36", () => {
    const schema = read("plugins/community/src/schema.ts");
    expect(schema).toContain("SCHEMA_VERSION = 41");
    for (const idx of ["idx_community_outbox_sent", "idx_community_notifications_read",
      "idx_community_admin_log_created", "idx_community_identity_created"])
      expect(schema).toContain(idx);
  });
});

describe("A0 email inbox DDL in repo", () => {
  test("both tables created idempotently and ensured on ingest/list", () => {
    const src = read("src/lib/email-inbox-store.ts");
    expect(src).toContain("CREATE TABLE IF NOT EXISTS email_inbox_messages");
    expect(src).toContain("CREATE TABLE IF NOT EXISTS email_inbox_attachments");
    expect(src).toContain("updated_at");
    expect((src.match(/ensureInboxSchema\(DB\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
