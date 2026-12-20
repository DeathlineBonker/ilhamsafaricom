// Architecture reason (mega P2): Mailketing is courier only, one site door; retained locks pin door wiring.
// @ts-ignore - bun:test types are not available under npm; this test runs with bun (bun test).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { sendSiteEmail, SiteEmailNotConfiguredError } from "../src/door";
import { sendViaMailketing, takeLastDeliveryMessageId } from "../src/mailer";

const msg = { to: "member@example.com", subject: "Halo", text: "isi" };

describe("sendSiteEmail — one site door", () => {
  it("sends through the pipeline when locals carry it", async () => {
    const sent: unknown[] = [];
    const locals = {
      emdash: {
        email: {
          isAvailable: () => true,
          send: async (message: unknown, source: string) => { sent.push([message, source]); },
        },
      },
    };
    const result = await sendSiteEmail(locals, msg, "site-contact");
    expect(result.via).toBe("pipeline");
    expect(sent).toEqual([[msg, "site-contact"]]);
  });

  it("fails visibly when no provider is selected", async () => {
    const locals = {
      emdash: { email: { isAvailable: () => false, send: async () => {} } },
    };
    await expect(sendSiteEmail(locals, msg, "site-contact"))
      .rejects.toBeInstanceOf(SiteEmailNotConfiguredError);
  });

  it("requirePipeline refuses the anonymous fallback (test email proof)", async () => {
    await expect(sendSiteEmail({}, msg, "mailketing-test", { requirePipeline: true }))
      .rejects.toBeInstanceOf(SiteEmailNotConfiguredError);
    await expect(sendSiteEmail(null, msg, "mailketing-test", { requirePipeline: true }))
      .rejects.toBeInstanceOf(SiteEmailNotConfiguredError);
  });
});

describe("mailer messageId", () => {
  const okFetch = (body: unknown) => async () =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

  it("returns messageId from data.message_id and records it for take", async () => {
    const result = await sendViaMailketing(
      { to: "a@example.com", subject: "S1", text: "x" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: okFetch({ success: true, data: { message_id: "mk-1" } }) },
    );
    expect(result.messageId).toBe("mk-1");
    // Wrong recipient/subject cannot consume it; right one consumes once.
    expect(takeLastDeliveryMessageId("b@example.com", "S1")).toBeUndefined();
    expect(takeLastDeliveryMessageId("a@example.com", "S1")).toBe("mk-1");
    expect(takeLastDeliveryMessageId("a@example.com", "S1")).toBeUndefined();
  });

  it("accepts alternate id fields the API might give", async () => {
    for (const [body, expected] of [
      [{ success: true, data: { id: 42 } }, "42"],
      [{ success: true, message_id: "mk-top" }, "mk-top"],
      [{ success: true, data: {} }, undefined],
    ] as const) {
      const result = await sendViaMailketing(
        { to: "a@example.com", subject: "S2", text: "x" },
        { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: okFetch(body) },
      );
      expect(result.messageId).toBe(expected);
    }
  });

  it("refuses multiple recipients instead of silently dropping them", async () => {
    await expect(sendViaMailketing(
      { to: ["a@example.com", "b@example.com"], subject: "S", text: "x" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: okFetch({ success: true }) },
    )).rejects.toThrow("one recipient per send");
  });

  it("passes an abort signal so a hung API fails as a send error", async () => {
    let seenSignal: unknown;
    const fetchFn = async (_url: unknown, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    };
    await sendViaMailketing(
      { to: "a@example.com", subject: "S3", text: "x" },
      { apiToken: "t", defaultFromEmail: "noreply@ilhamsafari.com", fetchFn: fetchFn as never },
    );
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });
});

describe("one transport door guard", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const read = (rel: string) => readFileSync(root + rel, "utf8");

  it("src senders do not import the mailer directly", () => {
    for (const rel of [
      "src/lib/member-auth.ts",
      "src/pages/api/contact.ts",
      "src/pages/api/mailketing-settings.ts",
    ]) {
      expect(read(rel)).not.toContain("sendViaMailketing");
      expect(read(rel)).toContain("sendSiteEmail");
    }
  });

  it("test email requires the pipeline", () => {
    expect(read("src/pages/api/mailketing-settings.ts")).toContain("requirePipeline: true");
  });

  it("admin status is honest: no Connected from a saved token", () => {
    const admin = read("plugins/mailketing/src/admin.tsx");
    expect(admin).not.toContain('"Connected"');
    expect(admin).toContain("not yet proven");
    expect(admin).toContain("Pipeline proven");
  });
});

describe("runtime import safety (PR #246 404 regression)", () => {
  it("no runtime file imports the descriptor index", async () => {
    const files = [
      "../../community/src/plugin.ts",
      "../../payment/src/plugin.ts",
      "../../../src/lib/member-auth.ts",
      "../../../src/pages/api/contact.ts",
      "../../../src/pages/api/mailketing-settings.ts",
      "../../../src/pages/api/community/manage/[route].ts",
    ];
    for (const f of files) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      expect(src).not.toContain("mailketing/src/index\"");
      expect(src).not.toContain("mailketing/src/index')");
    }
  });
});
