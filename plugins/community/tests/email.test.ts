// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../src/schema";
import {
  DEFAULT_PREFS, backoffMinutes, prefsAllow, renderEmail,
} from "../src/email";
import { escapeHtml } from "../../../src/lib/format";

describe("prefsAllow", () => {
  test("defaults allow every category", () => {
    expect(prefsAllow(DEFAULT_PREFS, "announcements")).toBe(true);
    expect(prefsAllow(DEFAULT_PREFS, "admin_alerts")).toBe(true);
  });
  test("category opt-out blocks only that category", () => {
    const prefs = { ...DEFAULT_PREFS, announcements: false };
    expect(prefsAllow(prefs, "announcements")).toBe(false);
    expect(prefsAllow(prefs, "quests")).toBe(true);
  });
  test("daily summary off blocks non-transactional, mandatory passes", () => {
    const prefs = { ...DEFAULT_PREFS, daily_summary: false };
    expect(prefsAllow(prefs, "welcome")).toBe(false);
    expect(prefsAllow(prefs, "welcome", true)).toBe(true);
  });
});

describe("backoffMinutes", () => {
  test("grows and caps at 60", () => {
    expect(backoffMinutes(1)).toBe(5);
    expect(backoffMinutes(2)).toBe(10);
    expect(backoffMinutes(3)).toBe(20);
    expect(backoffMinutes(9)).toBe(60);
  });
});

describe("renderEmail", () => {
  const content = {
    subject: "Hi", heading: "<script>alert(1)</script>",
    body: "First para.\n\nSecond <b>para</b>.",
    ctaLabel: "Open", ctaPath: "/community/sdq",
  };
  test("escapes heading/body and builds absolute CTA", () => {
    const out = renderEmail(content, "https://dev.ilhamsafari.com", "https://dev.ilhamsafari.com/community/sdq/unsubscribe?token=x&category=announcements");
    expect(out.html).not.toContain("<script>alert(1)</script>");
    expect(out.html).toContain("&lt;script&gt;");
    // Pola C: staging renders short links on sdq-dev, never the
    // personal domain or the long community path.
    expect(out.html).toContain("https://sdq-dev.nulis.in/");
    expect(out.html).toContain("https://sdq-dev.nulis.in/unsubscribe?");
    expect(out.html).not.toContain("ilhamsafari.com/community");
    expect(out.html).not.toContain("/community/sdq");
    expect(out.text).toContain("https://sdq-dev.nulis.in/");
    expect(out.html).toContain("Unsubscribe");
    expect(out.text).toContain("Unsubscribe:");
  });
  test("transactional render has no unsubscribe", () => {
    const out = renderEmail(content, "https://ilhamsafari.com", null);
    expect(out.html).toContain("https://sdq.nulis.in/");
    expect(out.html).not.toContain("/community/sdq");
    expect(out.html).not.toContain("Unsubscribe");
    expect(out.text).not.toContain("Unsubscribe:");
  });
  test("escapeHtml covers quotes", () => {
    expect(escapeHtml(`a"b'c&d`)).toBe("a&quot;b&#39;c&amp;d");
  });
});

// --- Slice B: drain tulang (timeout/claim/stale/requeue/status) ---
// @ts-ignore bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  classifyEmailError, communityOutboxStatus, drainOutbox, emailPriority,
  extractMessageId, requeueCommunityOutbox,
} from "../src/email";
import {
  OUTBOX_DRAIN_BATCH, OUTBOX_DRAIN_BUDGET_MS, OUTBOX_SEND_TIMEOUT_MS,
} from "../../../src/lib/email-outbox";
import { readFileSync } from "node:fs";
import { COMMUNITY_ID } from "../src/constants";

function outboxDb() {
  const raw = new Database(":memory:");
  raw.exec(`CREATE TABLE community_email_outbox (
    id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
    email TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
    subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
    claimed_at TEXT, message_id TEXT, priority INTEGER,
    sent_at TEXT, last_error TEXT, created_at TEXT NOT NULL)`);
  raw.exec(`CREATE TABLE community_email_drain_log (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
    sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
    retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`);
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
  const insert = (id: string, over: Record<string, unknown> = {}) => {
    const now = new Date().toISOString();
    const row = {
      id, community_id: COMMUNITY_ID, user_id: "u1", email: "a@example.com",
      kind: "welcome", category: "welcome", subject: "Hi", html: "<p>hi</p>",
      text: "hi", status: "pending", attempts: 0, dedupe_key: `k:${id}`,
      scheduled_at: now, created_at: now, claimed_at: null, priority: null, ...over,
    };
    raw.prepare(`INSERT INTO community_email_outbox
      (id, community_id, user_id, email, kind, category, subject, html, text,
       status, attempts, dedupe_key, scheduled_at, created_at, claimed_at, priority)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(row.id, row.community_id, row.user_id, row.email, row.kind,
        row.category, row.subject, row.html, row.text, row.status,
        row.attempts, row.dedupe_key, row.scheduled_at, row.created_at,
        row.claimed_at, row.priority);
  };
  const get = (id: string) =>
    raw.prepare("SELECT * FROM community_email_outbox WHERE id = ?").get(id) as any;
  return { raw, db, insert, get };
}

describe("slice B classify/extract", () => {
  test("permanent vs transient", () => {
    expect(classifyEmailError(new Error("Mailketing delivery failed: HTTP 401 Unauthorized"))).toBe("permanent");
    expect(classifyEmailError(new Error("Email is not configured yet."))).toBe("permanent");
    expect(classifyEmailError(new Error("HTTP 503"))).toBe("transient");
    expect(classifyEmailError(new Error("fetch failed"))).toBe("transient");
    expect(classifyEmailError(Object.assign(new Error("x"), { status: 429 }))).toBe("transient");
  });
  test("messageId apa adanya, tidak dikarang", () => {
    expect(extractMessageId({ messageId: "m-1", success: true })).toBe("m-1");
    expect(extractMessageId({ data: { message_id: 42 } })).toBe("42");
    expect(extractMessageId(undefined)).toBeNull();
    expect(extractMessageId({ success: true })).toBeNull();
  });
  test("kapasitas drain: >=30/menit total, timeout di atas mailer, muat cron", () => {
    // Dua outbox x batch ini per menit cron (lantai kontrak 30).
    expect(OUTBOX_DRAIN_BATCH * 2).toBeGreaterThanOrEqual(30);
    // Di atas abort fetch mailer 10s: kiriman lambat yang berhasil
    // tercatat, bukan di-retry jadi duplikat.
    expect(OUTBOX_SEND_TIMEOUT_MS).toBeGreaterThan(10_000);
    // Start terakhir + satu kiriman terburuk muat di hook cron 50s.
    expect(OUTBOX_DRAIN_BUDGET_MS + OUTBOX_SEND_TIMEOUT_MS).toBeLessThanOrEqual(50_000);
  });
});

describe("slice B drainOutbox", () => {
  test("gerbang §8: >48 jam non-transaksional basi, transaksional terkirim + messageId", async () => {
    const { db, insert, get } = outboxDb();
    const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    insert("old-welcome", { created_at: old, scheduled_at: old });
    insert("old-plan", { created_at: old, scheduled_at: old, kind: "plan_active", category: "transactional" });
    const sentTo: string[] = [];
    const out = await drainOutbox(async (m) => { sentTo.push(m.to); return { messageId: "mk-9" }; }, 5, { db });
    expect(out.stale).toBe(1);
    expect(out.sent).toBe(1);
    expect(get("old-welcome").status).toBe("stale");
    expect(get("old-plan").status).toBe("sent");
    expect(get("old-plan").message_id).toBe("mk-9");
    expect(sentTo).toHaveLength(1);
  });
  test("permanen parkir sekali, transien retry backoff", async () => {
    const { db, insert, get } = outboxDb();
    insert("perm");
    insert("trans", { email: "b@example.com" });
    const out = await drainOutbox(async (m) => {
      if (m.to.startsWith("a@")) throw new Error("HTTP 401 Unauthorized");
      throw new Error("HTTP 503 unavailable");
    }, 5, { db });
    expect(out.failed).toBe(1);
    expect(out.retried).toBe(1);
    expect(get("perm").status).toBe("failed");
    expect(get("perm").attempts).toBe(1);
    expect(get("trans").status).toBe("pending");
    expect(get("trans").attempts).toBe(1);
    expect(get("trans").scheduled_at > new Date().toISOString()).toBe(true);
  });
  test("timeout: tetap sending, tidak retry seketika (anti duplikat)", async () => {
    const { db, insert, get } = outboxDb();
    insert("slow");
    const out = await drainOutbox(
      () => new Promise((r) => setTimeout(() => r({ messageId: "late" }), 200)),
      5, { db, sendTimeoutMs: 20 });
    expect(out.timedOut).toBe(1);
    expect(out.sent).toBe(0);
    expect(get("slow").status).toBe("sending");
    expect(get("slow").attempts).toBe(0);
  });
  test("reclaim sending basi: attempts naik, habis jadi failed", async () => {
    const { db, insert, get } = outboxDb();
    const oldClaim = new Date(Date.now() - 60 * 60000).toISOString();
    insert("stuck", { status: "sending", claimed_at: oldClaim, attempts: 1 });
    insert("stuck-max", { status: "sending", claimed_at: oldClaim, attempts: 4, email: "b@example.com" });
    const out = await drainOutbox(async () => ({ messageId: "m" }), 5, { db });
    expect(get("stuck-max").status).toBe("failed");
    expect(get("stuck-max").attempts).toBe(5);
    // stuck direclaim (attempts 2) lalu terkirim drain yang sama
    expect(get("stuck").status).toBe("sent");
    expect(out.failed).toBe(1);
  });
  test("requeue failed/stale + status counts/daftar persis", async () => {
    const { db, insert, get } = outboxDb();
    insert("f1", { status: "failed", attempts: 5 });
    insert("s1", { status: "stale", email: "b@example.com" });
    const status = await communityOutboxStatus(db);
    expect(status.counts.failed).toBe(1);
    expect(status.counts.stale).toBe(1);
    expect(status.held.map((h) => h.id).sort()).toEqual(["f1", "s1"]);
    expect(await requeueCommunityOutbox({ db, id: "f1" })).toBe(1);
    expect(get("f1").status).toBe("pending");
    expect(get("f1").attempts).toBe(0);
    expect(await requeueCommunityOutbox({ db })).toBe(1);
    expect(get("s1").status).toBe("pending");
  });
});

describe("notification contract 1: priority + measure + one door", () => {
  test("priority tiers: transactional > admin > social > broadcast", () => {
    expect(emailPriority("transactional", "member_banned")).toBe(0);
    expect(emailPriority("admin_alerts", "queue_pending")).toBe(1);
    expect(emailPriority("comments", "comment")).toBe(2);
    expect(emailPriority("announcements", "announcement")).toBe(3);
    expect(emailPriority("announcements", "category_post")).toBe(3);
  });
  test("transactional menyalip broadcast yang lebih tua", async () => {
    const { db, insert, get } = outboxDb();
    const older = new Date(Date.now() - 3600_000).toISOString();
    insert("bcast", { kind: "announcement", category: "announcements", priority: 3,
      email: "b@example.com", created_at: older, scheduled_at: older });
    insert("ban", { kind: "member_banned", category: "transactional", priority: 0,
      email: "t@example.com" });
    const order: string[] = [];
    const out = await drainOutbox(async (m) => { order.push(m.to); return { messageId: "m" }; },
      1, { db });
    expect(out.sent).toBe(1);
    expect(order).toEqual(["t@example.com"]);
    expect(get("ban").priority).toBe(0);
    expect(get("bcast").priority).toBe(3);
  });
  test("sentLast7Days per kind; yang lebih tua dari 7 hari tidak dihitung", async () => {
    const { raw, db, insert } = outboxDb();
    insert("s1", { status: "sent", kind: "comment", category: "comments" });
    insert("s2", { status: "sent", kind: "comment", category: "comments", email: "b@example.com" });
    insert("s3", { status: "sent", kind: "announcement", category: "announcements", email: "c@example.com" });
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 8 * 86400000).toISOString();
    raw.prepare("UPDATE community_email_outbox SET sent_at = ? WHERE id IN ('s1','s2')").run(now);
    raw.prepare("UPDATE community_email_outbox SET sent_at = ? WHERE id = 's3'").run(old);
    const status = await communityOutboxStatus(db);
    expect(status.sentLast7Days).toEqual([{ kind: "comment", n: 2 }]);
  });
  test("community tidak mengirim email uang lagi", () => {
    const e = readFileSync(new URL("../src/email.ts", import.meta.url), "utf8");
    expect(e).not.toContain("notifyPlanActive");
    expect(e).not.toContain("notifyAdminPaymentProof");
    expect(e).toContain("paymentAlertRecipients");
  });
});

describe("Batch 1: satu mesin bersama", () => {
  test("requeue stale memperbarui created_at lalu drain terkirim (loop mati)", async () => {
    const { db, insert, get } = outboxDb();
    const old = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    insert("stale1", { status: "stale", created_at: old, scheduled_at: old });
    expect(await requeueCommunityOutbox({ db, id: "stale1" })).toBe(1);
    expect(get("stale1").created_at > old).toBe(true);
    const out = await drainOutbox(async () => ({ messageId: "m" }), 5, { db });
    expect(out.stale).toBe(0);
    expect(out.sent).toBe(1);
    expect(get("stale1").status).toBe("sent");
  });
  test("satu drain mengirim batch penuh 20", async () => {
    const { db, insert } = outboxDb();
    for (let i = 0; i < 25; i++)
      insert(`r${i}`, { email: `u${i}@example.com`, priority: 2 });
    const out = await drainOutbox(async () => ({ messageId: "m" }), undefined, { db });
    expect(out.sent).toBe(20);
  });
  test("tidak ada mesin kedua: drain SQL hanya di engine bersama", () => {
    for (const rel of ["../src/email.ts", "../../payment/src/email.ts"]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(src).toContain("src/lib/email-outbox");
      expect(src).not.toContain("status = 'sending'");
      expect(src).not.toContain("COALESCE(claimed_at");
      expect(src).not.toContain("ensureCommunityOutboxColumns");
    }
    const schema = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45); // floor; exact owner schema.test.ts
    expect(schema).toContain("community_email_drain_log");
  });
});

describe("Stage 4: staff alert satu inbox satu email", () => {
  test("EmDash id + person_id se-email = satu penerima, baris owner menang", async () => {
    const { dedupeStaffRecipients } = await import("../src/email");
    const out = dedupeStaffRecipients([
      { user_id: "emdash-owner", email: "Owner@Example.com" },
      { user_id: "owner-person", email: "owner@example.com" },
      { user_id: "staff-1", email: "staff@example.com" },
      { user_id: "staff-1-dup", email: " STAFF@example.com " },
    ], "owner-person");
    expect(out).toEqual([
      { user_id: "owner-person", email: "owner@example.com" },
      { user_id: "staff-1", email: "staff@example.com" },
    ]);
  });
});

describe("Batch 3: daily summary + brakes", () => {
  test("summary due 07:00 Makassar, catch-up later same day", async () => {
    const { dailySummaryDue, makassarDay, makassarMidnightUtc } =
      await import("../src/email");
    // 2026-12-19T23:00Z = 2026-12-20 07:00 Makassar.
    expect(dailySummaryDue(new Date("2026-12-19T22:59:00Z"))).toBe(false);
    expect(dailySummaryDue(new Date("2026-12-19T23:00:00Z"))).toBe(true);
    expect(dailySummaryDue(new Date("2026-12-20T10:00:00Z"))).toBe(true);
    expect(makassarDay(new Date("2026-12-19T23:00:00Z")).date).toBe("2026-12-20");
    expect(makassarMidnightUtc(new Date("2026-12-19T23:00:00Z")))
      .toBe("2026-12-19T16:00:00.000Z");
  });
  test("cap + stopped-address classification", async () => {
    const { nonMandatoryCapReached, NON_MANDATORY_DAILY_CAP,
      isPermanentAddressFailure } = await import("../src/email");
    expect(nonMandatoryCapReached(NON_MANDATORY_DAILY_CAP - 1)).toBe(false);
    expect(nonMandatoryCapReached(NON_MANDATORY_DAILY_CAP)).toBe(true);
    expect(isPermanentAddressFailure("Invalid recipient email address")).toBe(true);
    expect(isPermanentAddressFailure("Mailbox not found")).toBe(true);
    // A bad provider token must never stop every recipient.
    expect(isPermanentAddressFailure("HTTP 401 Unauthorized")).toBe(false);
    expect(isPermanentAddressFailure("HTTP 503 unavailable")).toBe(false);
  });
  test("no per-event social email: summary lane is bell-only", () => {
    const e = readFileSync(new URL("../src/email.ts", import.meta.url), "utf8");
    expect(e).toContain('lane === "summary") return 0');
    expect(e).toContain("sweepDailySummary");
    expect(e).toContain("community_email_stopped");
    const plugin = readFileSync(new URL("../src/plugin.ts", import.meta.url), "utf8");
    expect(plugin.indexOf("drainOutbox("))
      .toBeLessThan(plugin.indexOf("sweepDailySummary()"));
  });
});

describe("Batch K link guard (community)", () => {
  const content = {
    subject: "Hi", heading: "Hello", body: "Body.",
    ctaLabel: "Open", ctaPath: "/community/sdq",
  };
  test("wrong-environment unsubscribe/CTA host ditolak di render", () => {
    expect(() => renderEmail(content, "https://dev.ilhamsafari.com",
      "https://ilhamsafari.com/community/sdq/unsubscribe?token=x"))
      .toThrow(/email link guard/);
    expect(() => renderEmail(
      { ...content, ctaPath: "https://ilhamsafari.com/community/sdq" },
      "https://dev.ilhamsafari.com", null)).toThrow(/wrong-environment/);
  });
});

describe("Pola C: link hostname komunitas + sender per kategori", () => {
  test("canonical origins memuat sdq/sdq-dev (pin BETTER_AUTH_URL sah)", async () => {
    const { canonicalOrigins } = await import("../src/email");
    expect(canonicalOrigins()).toContain("https://sdq.nulis.in");
    expect(canonicalOrigins()).toContain("https://sdq-dev.nulis.in");
  });
  test("communityAbsoluteUrl: pendek, satu rumah per environment", async () => {
    const { communityAbsoluteUrl } = await import("../src/constants");
    expect(communityAbsoluteUrl("/community/sdq/plans", "https://sdq.nulis.in"))
      .toBe("https://sdq.nulis.in/plans");
    expect(communityAbsoluteUrl("/community/sdq/join?invite=ABC", "https://dev.ilhamsafari.com"))
      .toBe("https://sdq-dev.nulis.in/join?invite=ABC");
    expect(communityAbsoluteUrl("https://ilhamsafari.com/community/sdq/feed/x", "https://sdq-dev.nulis.in"))
      .toBe("https://sdq.nulis.in/feed/x");
    expect(communityAbsoluteUrl("https://example.com/community/sdq", "https://sdq.nulis.in"))
      .toBe("https://example.com/community/sdq");
  });
  test("sender: announcements news@, mandatory/summary team@", async () => {
    const { senderForCategory } =
      await import("../../mailketing/src/door");
    expect(senderForCategory("announcements")).toBe("news@sdq.nulis.in");
    expect(senderForCategory("transactional")).toBe("team@sdq.nulis.in");
    expect(senderForCategory("daily_summary")).toBe("team@sdq.nulis.in");
    expect(senderForCategory(undefined)).toBeUndefined();
  });
  test("drain meneruskan kategori + fromEmail per baris", async () => {
    const { db, insert } = outboxDb();
    insert("bcast", { kind: "announcement", category: "announcements",
      priority: 3, email: "b@example.com" });
    insert("mand", { kind: "invite", category: "transactional",
      priority: 0, email: "t@example.com" });
    const seen: { to: string; category?: string; fromEmail?: string }[] = [];
    const out = await drainOutbox(async (m) => {
      seen.push({ to: m.to, category: m.category, fromEmail: m.fromEmail });
      return { messageId: "m" };
    }, 5, { db });
    expect(out.sent).toBe(2);
    expect(seen).toEqual([
      { to: "t@example.com", category: "transactional",
        fromEmail: "team@sdq.nulis.in" },
      { to: "b@example.com", category: "announcements",
        fromEmail: "news@sdq.nulis.in" },
    ]);
  });
});
