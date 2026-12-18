// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PREFS, backoffMinutes, escapeHtml, prefsAllow, renderEmail,
} from "../src/email";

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
  test("master switch blocks all non-transactional", () => {
    const prefs = { ...DEFAULT_PREFS, email_all: false };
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
    expect(out.html).toContain("https://dev.ilhamsafari.com/community/sdq");
    expect(out.html).toContain("Unsubscribe");
    expect(out.text).toContain("Unsubscribe:");
  });
  test("transactional render has no unsubscribe", () => {
    const out = renderEmail(content, "https://ilhamsafari.com", null);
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
  classifyEmailError, communityOutboxStatus, drainOutbox,
  extractMessageId, requeueCommunityOutbox, DRAIN_BATCH,
} from "../src/email";
import { COMMUNITY_ID } from "../src/constants";

function outboxDb() {
  const raw = new Database(":memory:");
  raw.exec(`CREATE TABLE community_email_outbox (
    id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
    email TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
    subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
    sent_at TEXT, last_error TEXT, created_at TEXT NOT NULL, claimed_at TEXT)`);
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
      scheduled_at: now, created_at: now, claimed_at: null, ...over,
    };
    raw.prepare(`INSERT INTO community_email_outbox
      (id, community_id, user_id, email, kind, category, subject, html, text,
       status, attempts, dedupe_key, scheduled_at, created_at, claimed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(row.id, row.community_id, row.user_id, row.email, row.kind,
        row.category, row.subject, row.html, row.text, row.status,
        row.attempts, row.dedupe_key, row.scheduled_at, row.created_at,
        row.claimed_at);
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
  test("batch kecil di bawah hook", () => {
    expect(DRAIN_BATCH).toBeLessThanOrEqual(5);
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
