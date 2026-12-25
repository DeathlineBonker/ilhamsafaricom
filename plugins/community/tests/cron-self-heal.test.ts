// Architecture reason (mega P2): cron registration self-heal; DB behaviour asserted, retained locks pin cron wiring.
// @ts-ignore - bun:test types are not available under npm; this test runs with bun (bun test).
import { describe, expect, it } from "bun:test";
// @ts-ignore - bun:sqlite is a Bun builtin.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { COMMUNITY_CRON_NAME, ensureCommunityCronRegistered } from "../src/plugin";
import { PAYMENT_CRON_NAME, ensurePaymentCronRegistered } from "../../payment/src/plugin";

/** D1-shaped shim over real SQLite so the upsert SQL itself is proven,
 *  not just string-matched. */
function fakeD1() {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE _emdash_cron_tasks (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, task_name TEXT NOT NULL,
    schedule TEXT NOT NULL, is_oneshot INTEGER NOT NULL DEFAULT 0, data TEXT,
    next_run_at TEXT NOT NULL, last_run_at TEXT, status TEXT NOT NULL DEFAULT 'idle',
    locked_at TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT,
    UNIQUE (plugin_id, task_name))`);
  const shim = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        run: async () => { db.run(sql, ...(values as never[])); },
      }),
    }),
  };
  const row = (pluginId: string, taskName: string) =>
    db.query("SELECT * FROM _emdash_cron_tasks WHERE plugin_id = ? AND task_name = ?")
      .get(pluginId, taskName) as Record<string, unknown> | null;
  return { db, shim, row };
}

describe("cron registration self-heal", () => {
  it("registers community + payment tasks when the table is empty", async () => {
    const { shim, row } = fakeD1();
    expect(await ensureCommunityCronRegistered(shim)).toBe(true);
    expect(await ensurePaymentCronRegistered(shim)).toBe(true);
    for (const [pluginId, taskName] of [["community", COMMUNITY_CRON_NAME], ["payment", PAYMENT_CRON_NAME]]) {
      const task = row(pluginId, taskName);
      expect(task?.schedule).toBe("* * * * *");
      expect(task?.enabled).toBe(1);
      expect(task?.status).toBe("idle");
      expect(String(task?.next_run_at) > new Date().toISOString()).toBe(true);
    }
  });

  it("repairs a disabled/drifted row and leaves a healthy row untouched", async () => {
    const { db, shim, row } = fakeD1();
    db.run(
      "INSERT INTO _emdash_cron_tasks (id, plugin_id, task_name, schedule, is_oneshot, next_run_at, status, enabled) VALUES ('x', 'community', ?, '0 0 * * *', 0, '2020-01-01T00:00:00.000Z', 'idle', 0)",
      [COMMUNITY_CRON_NAME],
    );
    await ensureCommunityCronRegistered(shim);
    const repaired = row("community", COMMUNITY_CRON_NAME);
    expect(repaired?.enabled).toBe(1);
    expect(repaired?.schedule).toBe("* * * * *");
    expect(String(repaired?.next_run_at) > new Date().toISOString()).toBe(true);

    // Healthy row: next_run_at must not churn (starving the tick).
    db.run("UPDATE _emdash_cron_tasks SET next_run_at = '2030-01-01T00:00:00.000Z' WHERE plugin_id = 'community'");
    await ensureCommunityCronRegistered(shim);
    expect(row("community", COMMUNITY_CRON_NAME)?.next_run_at).toBe("2030-01-01T00:00:00.000Z");
  });

  it("reports failure instead of throwing when the table is missing", async () => {
    const broken = {
      prepare: () => ({ bind: () => ({ run: async () => { throw new Error("no such table"); } }) }),
    };
    expect(await ensureCommunityCronRegistered(broken)).toBe(false);
    expect(await ensurePaymentCronRegistered(broken)).toBe(false);
  });
});

describe("cron wiring guard", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const read = (rel: string) => readFileSync(root + rel, "utf8");

  it("no silent optional-chaining registration, self-heal on boot", () => {
    for (const rel of ["plugins/community/src/plugin.ts", "plugins/payment/src/plugin.ts", "plugins/analytics/src/plugin.ts"]) {
      const src = read(rel);
      expect(src).not.toContain("ctx.cron?.schedule");
      expect(src).toContain("createCronSelfHeal");
    }
    expect(read("plugins/community/src/plugin.ts")).toContain("void ensureCommunityCronRegistered()");
    expect(read("plugins/payment/src/plugin.ts")).toContain("void ensurePaymentCronRegistered()");
    expect(read("plugins/analytics/src/plugin.ts")).toContain("void ensureAnalyticsCronRegistered()");
    expect(read("src/lib/email-outbox.ts")).toContain("CRON REGISTRATION FAILED");
  });

  it("community non-email sweeps are not gated on ctx.email", () => {
    const src = read("plugins/community/src/plugin.ts");
    expect(src).not.toContain("|| !ctx.email");
    expect(src).toContain("sweepPlanTransitions");
  });
});
