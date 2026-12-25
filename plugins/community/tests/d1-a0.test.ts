// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../src/schema";
import { readFileSync, readdirSync } from "node:fs";
import { NOTIFICATION_CAP_PER_USER, RETENTION_BATCH, RETENTION_DAYS, retentionCutoff } from "../src/retention";

/**
 * A0 (D1 architecture contract 2026-12-16): one D1 now, at most two
 * books later (EmDash core + app). These guards keep that future split
 * cheap and the single thread healthy:
 *  - DB access only through the two getDb() doors (seam)
 *  - no JOIN into EmDash core tables from community/payment
 *    (sole exception: schema.ts v42 one-time identity copy)
 *  - hot-path query-site ceilings (budget: raising one needs a reason)
 *  - retention numbers + bounded batches + ledgers untouched
 *  - email inbox DDL exists in the repo (fresh DB must ingest)
 */
const read = (p: string) => readFileSync(p, "utf8");
const tsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsFiles(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []);

describe("A0 seam: two getDb doors only", () => {
  test("env.DB appears only in the three plugin store doors", () => {
    const hits = [...tsFiles("plugins/community/src"), ...tsFiles("plugins/payment/src"), ...tsFiles("plugins/analytics/src")]
      .filter((f) => read(f).includes("env.DB"));
    // Named exception (kontrak tulang cron/email §3.1): each plugin.ts
    // boot self-heal upserts its one row in EmDash's CORE cron table
    // (_emdash_cron_tasks) because EmDash has no boot hook and
    // plugin:activate fires only on first install. That is the core
    // book, not app data — it must not go through the app getDb doors
    // (and payment's door is unexported). No other env.DB anywhere.
    // Analytics Fase B (Henry approved 2026-12-25): analytics is
    // its own domain owner with its own store door; ceiling below.
    expect(hits.sort()).toEqual([
      "plugins/analytics/src/store.ts",
      "plugins/community/src/store.ts",
      "plugins/payment/src/orders.ts",
    ]);
  });
  test("no JOIN/FROM into EmDash core tables", () => {
    for (const f of [...tsFiles("plugins/community/src"), ...tsFiles("plugins/payment/src")]) {
      const src = read(f);
      // Two doors, fully separate (Henry 2026-12-19): community
      // identity is Better Auth only, role lives on the membership
      // (member|staff|editor|admin; owner = owner_user_id), and
      // identity.ts reads ZERO EmDash core rows — no bridge, no
      // ceremony, no live EmDash role/roster/provisioning reads.
      // Sole contract-backed exception: schema.ts, whose v42
      // migration copies ba_user_id + role once from the dying
      // identity-link table and the live EmDash role before
      // dropping the bridge (kontrak refined identity §4). That
      // copy may read `users` read-only; no other core table, no
      // write to users, nowhere else — identity.ts included.
      if (f === "plugins/community/src/schema.ts") {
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
    // Phase B taxonomy 2026-12-20, Henry approved 13-file revision:
    // feed +2 for cross-kind slug check, kind lookup, assignment
    // cleanup on topic delete; classroom +9 for topic set/attach,
    // prerequisite check, delete cleanup, duplicate assignment copy.
    // Admin taxonomy writes + one batched topic attach per list,
    // not per-row N+1 on member hot paths.
    "plugins/community/src/feed.ts": 85,
    "plugins/community/src/classroom.ts": 74,
    "plugins/community/src/store.ts": 43,
    "plugins/community/src/members.ts": 26,
    "plugins/community/src/tiers.ts": 23,
    // Analytics store door ceiling (Fase B): consent/outbox/rollup.
    "plugins/analytics/src/store.ts": 20,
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
    // Exact numbers are the contract here, reason: these are the
    // retention windows Henry approved (A0 2026-12-16; unread 365d +
    // 1,000/user cap mega contract 2026-12-20 §1.6) — silently
    // changing one deletes member data on a schedule nobody agreed.
    expect(RETENTION_DAYS).toEqual({ sentOutbox: 90, readNotifications: 180, unreadNotifications: 365, adminLog: 365, identitySignals: 365 });
    expect(NOTIFICATION_CAP_PER_USER).toBe(1000);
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
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45); // floor; exact owner schema.test.ts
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
