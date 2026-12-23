// Slice B: cashier outbox drain tulang — timeout berjenjang, claim
// atomik, reclaim basi attempts naik, permanen vs transien,
// messageId tercatat, requeue owner, status. Payment selalu relevan:
// tidak ada gerbang basi >48 jam di outbox ini.
// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  cashierOutboxStatus, drainCashierEmails,
  cashierEmailPriority, enqueueCashierEmail,
  requeueCashierOutbox,
} from "../src/email";
import {
  OUTBOX_DRAIN_BATCH, OUTBOX_DRAIN_BUDGET_MS, OUTBOX_SEND_TIMEOUT_MS,
  classifyEmailError, emailLinkViolations, extractMessageId,
  renderEmailTemplate,
} from "../../../src/lib/email-outbox";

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
    expect(classifyEmailError(new Error("HTTP 403 Forbidden"))).toBe("permanent");
    expect(classifyEmailError(new Error("Mailketing API token is required."))).toBe("permanent");
    expect(classifyEmailError(new Error("HTTP 500"))).toBe("transient");
    expect(classifyEmailError(new Error("network down"))).toBe("transient");
  });
  test("messageId apa adanya", () => {
    expect(extractMessageId({ messageId: "mk-1" })).toBe("mk-1");
    expect(extractMessageId(undefined)).toBeNull();
  });
  test("kapasitas: >=30/menit total, timeout di atas mailer, muat cron", () => {
    expect(OUTBOX_DRAIN_BATCH * 2).toBeGreaterThanOrEqual(30);
    expect(OUTBOX_SEND_TIMEOUT_MS).toBeGreaterThan(10_000);
    expect(OUTBOX_DRAIN_BUDGET_MS + OUTBOX_SEND_TIMEOUT_MS).toBeLessThanOrEqual(50_000);
  });
  test("prioritas: alert staf sebelum receipt buyer", () => {
    expect(cashierEmailPriority("proof-alert")).toBeLessThan(cashierEmailPriority("paid"));
    expect(cashierEmailPriority("fulfillment-failed")).toBeLessThan(cashierEmailPriority("paid"));
    expect(cashierEmailPriority("paid")).toBeLessThan(cashierEmailPriority("paid-alert"));
  });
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

describe("Batch 1: mesin bersama di payment", () => {
  test("proof-alert menyalip receipt yang antre lebih dulu", async () => {
    const { db } = d1Shim();
    await enqueueCashierEmail(db, { kind: "paid", order,
      recipient: "buyer@example.com", payUrl: "https://x/pay/ord-1" });
    await enqueueCashierEmail(db, { kind: "proof-alert", order,
      recipient: "owner@example.com", payUrl: "https://x/pay/ord-1" });
    const orderSent: string[] = [];
    const out = await drainCashierEmails(db, async (m) => {
      orderSent.push(m.to); return { messageId: "m" };
    }, { limit: 1 });
    expect(out.sent).toBe(1);
    expect(orderSent).toEqual(["owner@example.com"]);
  });
  test("reclaim baris sending tanpa claimed_at (dulu tidak pernah)", async () => {
    const { raw, db, all } = d1Shim();
    await enqueue(db);
    const old = new Date(Date.now() - 60 * 60000).toISOString();
    raw.prepare("UPDATE payment_email_outbox SET status = 'sending', claimed_at = NULL, scheduled_at = ?")
      .run(old);
    const out = await drainCashierEmails(db, async () => ({ messageId: "m" }));
    expect(out.sent).toBe(1);
    expect(all()[0].status).toBe("sent");
    expect(all()[0].attempts).toBe(1);
  });
  test("counts.stale jujur dari tabel; requeue menghidupkan + created_at segar", async () => {
    const { raw, db, all } = d1Shim();
    await enqueue(db);
    const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    raw.prepare("UPDATE payment_email_outbox SET status = 'stale', created_at = ?").run(old);
    const status = await cashierOutboxStatus(db);
    expect(status.counts.stale).toBe(1);
    expect(status.held).toHaveLength(1);
    expect(await requeueCashierOutbox(db)).toBe(1);
    expect(all()[0].status).toBe("pending");
    expect(all()[0].created_at > old).toBe(true);
    const out = await drainCashierEmails(db, async () => ({ messageId: "m" }));
    expect(out.sent).toBe(1);
  });
});

describe("regression: tabel payment lama tanpa priority/message_id", () => {
  test("ensure menambah kolom dulu baru index; status/drain/enqueue jalan", async () => {
    const { raw, db, all } = d1Shim();
    // Pre-Batch-1 table shape: no message_id, no priority, no index.
    raw.exec(`CREATE TABLE payment_email_outbox (
       id TEXT PRIMARY KEY, order_id TEXT NOT NULL, kind TEXT NOT NULL,
       recipient TEXT NOT NULL, subject TEXT NOT NULL,
       html TEXT NOT NULL, text TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
       dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
       claimed_at TEXT, last_error TEXT,
       created_at TEXT NOT NULL, sent_at TEXT)`);
    const now = new Date().toISOString();
    raw.prepare(`INSERT INTO payment_email_outbox
      (id, order_id, kind, recipient, subject, html, text, dedupe_key,
       scheduled_at, created_at) VALUES ('old-1','ord-0','proof-alert',
       'owner@example.com','s','h','t','old-key',?,?)`).run(now, now);
    // Status (ensure) must not throw "no such column: priority".
    const status = await cashierOutboxStatus(db);
    expect(status.counts.pending).toBe(1);
    const cols = (raw.prepare("PRAGMA table_info(payment_email_outbox)").all() as any[])
      .map((c) => c.name);
    expect(cols).toContain("priority");
    expect(cols).toContain("message_id");
    const idx = raw.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_payment_email_outbox_drain'",
    ).get() as any;
    expect(idx?.name).toBe("idx_payment_email_outbox_drain");
    // Backfill ran for the old pending row.
    expect(all()[0].priority).toBe(0);
    // Enqueue + drain work on the migrated old table.
    expect(await enqueue(db)).toBe(true);
    const out = await drainCashierEmails(db, async () => ({ messageId: "m" }));
    expect(out.sent).toBe(2);
  });
});

describe("Batch K link guard", () => {
  const render = (ctaUrl: string, brandUrl?: string) => renderEmailTemplate({
    brand: "Shop", brandUrl, heading: "Hi", bodyHtml: "<p>x</p>",
    ctaLabel: "Open", ctaUrl,
  });
  test("relative /pay CTA ditolak di render, bukan terkirim mati", () => {
    expect(() => render("/pay/ord-1?t=tok")).toThrow(/email link guard/);
    return expect(enqueueCashierEmail(d1Shim().db, {
      kind: "paid", order, recipient: "b@example.com", payUrl: "/pay/ord-1",
    })).rejects.toThrow(/email link guard/);
  });
  test("host environment salah ditolak; absolut benar + eksternal lolos", () => {
    expect(() => render("https://ilhamsafari.com/pay/1",
      "https://dev.ilhamsafari.com")).toThrow(/wrong-environment/);
    expect(render("https://dev.ilhamsafari.com/pay/1?t=tok",
      "https://dev.ilhamsafari.com")).toContain("dev.ilhamsafari.com/pay/1");
    expect(emailLinkViolations(
      '<a href="https://zoom.us/j/1">join</a><a href="mailto:a@b.co">m</a>',
      "https://dev.ilhamsafari.com")).toEqual([]);
    expect(emailLinkViolations('<img src="/media/x.png">',
      "https://dev.ilhamsafari.com")).toHaveLength(1);
  });
  test("baris lama berlink relatif dikarantina drain, tidak terkirim", async () => {
    const { raw, db, all } = d1Shim();
    await enqueue(db);
    raw.prepare("UPDATE payment_email_outbox SET html = ?")
      .run('<a href="/pay/ord-1">Open payment page</a>');
    let sends = 0;
    const out = await drainCashierEmails(db, async () => { sends++; });
    expect(sends).toBe(0);
    expect(out.failed).toBe(1);
    expect(all()[0].status).toBe("failed");
    expect(all()[0].last_error).toContain("quarantined");
  });
});
