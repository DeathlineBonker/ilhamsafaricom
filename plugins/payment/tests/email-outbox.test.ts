// Slice B: cashier outbox drain tulang — timeout berjenjang, claim
// atomik, reclaim basi attempts naik, permanen vs transien,
// messageId tercatat, requeue owner, status. Payment selalu relevan:
// tidak ada gerbang basi >48 jam di outbox ini.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  cashierOutboxStatus, classifyCashierError, drainCashierEmails,
  enqueueCashierEmail, extractCashierMessageId, requeueCashierOutbox,
  CASHIER_DRAIN_BATCH,
} from "../src/email";

function d1Shim() {
  const raw = new Database(":memory:");
  const norm = (v: unknown) => (v === undefined ? null : v);
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) { binds = args.map(norm); return stmt; },
        async run() {
          const r = raw.prepare(sql).run(...(binds as any[]));
          return { meta: { changes: r.changes } };
        },
        async first() { return raw.prepare(sql).get(...(binds as any[])) ?? null; },
        async all() { return { results: raw.prepare(sql).all(...(binds as any[])) }; },
      };
      return stmt;
    },
  };
  const get = (id: string) =>
    raw.prepare("SELECT * FROM payment_email_outbox WHERE id = ?").get(id) as any;
  const all = () =>
    raw.prepare("SELECT * FROM payment_email_outbox ORDER BY created_at").all() as any[];
  return { raw, db, get, all };
}

const order = { id: "ord-1", product_title: "Premium", total: 100000 };
const enqueue = (db: any, recipient = "buyer@example.com") =>
  enqueueCashierEmail(db, { kind: "paid", order, recipient, payUrl: "https://x/pay/ord-1" });

describe("slice B cashier classify/extract", () => {
  test("permanent vs transient", () => {
    expect(classifyCashierError(new Error("HTTP 403 Forbidden"))).toBe("permanent");
    expect(classifyCashierError(new Error("Mailketing API token is required."))).toBe("permanent");
    expect(classifyCashierError(new Error("HTTP 500"))).toBe("transient");
    expect(classifyCashierError(new Error("network down"))).toBe("transient");
  });
  test("messageId apa adanya", () => {
    expect(extractCashierMessageId({ messageId: "mk-1" })).toBe("mk-1");
    expect(extractCashierMessageId(undefined)).toBeNull();
  });
  test("batch kecil", () => { expect(CASHIER_DRAIN_BATCH).toBeLessThanOrEqual(5); });
});

describe("slice B drainCashierEmails", () => {
  test("terkirim + messageId; pipeline tanpa hasil = null", async () => {
    const { db, all } = d1Shim();
    await enqueue(db);
    await enqueue(db, "other@example.com");
    let n = 0;
    const out = await drainCashierEmails(db, async () =>
      (++n === 1 ? { messageId: "mk-77" } : undefined));
    expect(out.sent).toBe(2);
    const rows = all();
    expect(rows.map((r) => r.status)).toEqual(["sent", "sent"]);
    expect(rows.map((r) => r.message_id).sort()).toEqual(["mk-77", null].sort());
  });
  test("payment >48 jam tetap terkirim (relevan), bukan basi", async () => {
    const { raw, db, all } = d1Shim();
    await enqueue(db);
    const old = new Date(Date.now() - 96 * 3600 * 1000).toISOString();
    raw.prepare("UPDATE payment_email_outbox SET created_at = ?, scheduled_at = ?")
      .run(old, old);
    const status = await cashierOutboxStatus(db);
    expect(status.relevantOld).toHaveLength(1);
    const out = await drainCashierEmails(db, async () => ({ messageId: "m" }));
    expect(out.sent).toBe(1);
    expect(out.stale).toBe(0);
    expect(all()[0].status).toBe("sent");
  });
  test("permanen parkir sekali; requeue + dedupe tidak mengunci", async () => {
    const { db, all } = d1Shim();
    await enqueue(db);
    const out = await drainCashierEmails(db, async () => {
      throw new Error("HTTP 401 Unauthorized");
    });
    expect(out.failed).toBe(1);
    expect(all()[0].attempts).toBe(1);
    // Enqueue ulang transisi sama menghidupkan baris failed.
    expect(await enqueue(db)).toBe(true);
    expect(all()).toHaveLength(1);
    expect(all()[0].status).toBe("pending");
    expect(all()[0].attempts).toBe(0);
    // Gagal lagi, lalu requeue owner.
    await drainCashierEmails(db, async () => { throw new Error("HTTP 401"); });
    expect(all()[0].status).toBe("failed");
    expect(await requeueCashierOutbox(db)).toBe(1);
    expect(all()[0].status).toBe("pending");
    const ok = await drainCashierEmails(db, async () => ({ messageId: "mk-2" }));
    expect(ok.sent).toBe(1);
    expect(all()[0].message_id).toBe("mk-2");
  });
  test("transien retry, timeout tetap sending", async () => {
    const { db, all } = d1Shim();
    await enqueue(db);
    await enqueue(db, "slow@example.com");
    const out = await drainCashierEmails(db, async (m) => {
      if (m.to.startsWith("slow@"))
        return new Promise((r) => setTimeout(() => r({ messageId: "late" }), 200));
      throw new Error("HTTP 503");
    }, { sendTimeoutMs: 20 });
    expect(out.failed).toBe(0);
    expect(out.timedOut).toBe(1);
    const rows = all();
    expect(rows.find((r) => r.recipient.startsWith("buyer@")).status).toBe("pending");
    expect(rows.find((r) => r.recipient.startsWith("slow@")).status).toBe("sending");
  });
  test("reclaim sending basi attempts naik; status + drain terakhir", async () => {
    const { raw, db, all } = d1Shim();
    await enqueue(db);
    const oldClaim = new Date(Date.now() - 60 * 60000).toISOString();
    raw.prepare("UPDATE payment_email_outbox SET status = 'sending', claimed_at = ?, attempts = 4")
      .run(oldClaim);
    const out = await drainCashierEmails(db, async () => ({ messageId: "m" }));
    expect(out.failed).toBe(1);
    expect(all()[0].status).toBe("failed");
    expect(all()[0].attempts).toBe(5);
    const status = await cashierOutboxStatus(db);
    expect(status.counts.failed).toBe(1);
    expect(status.held).toHaveLength(1);
    expect(status.lastDrain?.failed).toBe(1);
  });
  test("receipt membawa baris hasil seller; sentLast7Days per kind", async () => {
    const { raw, db, all } = d1Shim();
    await enqueueCashierEmail(db, { kind: "paid", order,
      recipient: "buyer@example.com", payUrl: "https://x/pay/ord-1",
      outcomeLine: "Your VIP plan is active now." });
    expect(all()[0].text).toContain("Your VIP plan is active now.");
    expect(all()[0].html).toContain("Your VIP plan is active now.");
    await drainCashierEmails(db, async () => ({ messageId: "m" }));
    let status = await cashierOutboxStatus(db);
    expect(status.sentLast7Days).toEqual([{ kind: "paid", n: 1 }]);
    const old = new Date(Date.now() - 8 * 86400000).toISOString();
    raw.prepare("UPDATE payment_email_outbox SET sent_at = ?").run(old);
    status = await cashierOutboxStatus(db);
    expect(status.sentLast7Days).toEqual([]);
  });
});
