// @ts-ignore bun:test types are not installed in this repo
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  inviteRedeemAllowed, questWithdrawAllowed, safeErrorMessage,
} from "../src/rules";
import { mediaAccessAllowed, mediaHeaders } from "../src/media/registry";
import { clientIp, RATE_LIMITS } from "../src/ratelimit";
import { inviteCode } from "../src/invites";

const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("P1-13 generic client errors", () => {
  test("DB/driver internals collapse to fallback", () => {
    const db = new Error("D1_ERROR: no such table: community_posts at prepare");
    expect(safeErrorMessage(db, "Request failed.")).toBe("Request failed.");
    expect(safeErrorMessage(new Error("UNIQUE constraint failed: x.y"), "F")).toBe("F");
    expect(safeErrorMessage("boom", "F")).toBe("F");
  });
  test("allowlisted user messages pass; Zod is generic", () => {
    expect(safeErrorMessage(new Error("Your membership is not active."), "F"))
      .toBe("Your membership is not active.");
    const zod = new Error('[{"code":"too_big","path":["body"]}]'); zod.name = "ZodError";
    expect(safeErrorMessage(zod, "F")).toBe("Please check your input and try again.");
  });
  test("publishing errors are human, never generic Request failed", () => {
    for (const msg of ["Choose a category.", "Write a comment first.",
      "Comment is too long — max 5,000 characters.",
      "Slowmode: wait 42s before posting in this category again.",
      "Daily post limit reached: your Standard plan allows 3 posts per day. Try again tomorrow (Asia/Makassar), or upgrade your plan for a higher limit."])
      expect(safeErrorMessage(new Error(msg), "Request failed.")).toBe(msg);
    expect(safeErrorMessage(new Error("Slowmode: wait x; DROP TABLE"), "F")).toBe("F");
  });
  test("feed + payment routes use the safe mapper", () => {
    expect(src("src/pages/api/community/feed.ts")).toContain("safeErrorMessage");
    // Payment route is a thin forwarder; safe errors live in the plugin.
    expect(src("src/pages/api/payment.ts")).toContain("handlePaymentRequest(request,");
  });
});

describe("P1-8 invite redeem + code", () => {
  test("only active members redeem (banned/left/non-member blocked)", () => {
    expect(inviteRedeemAllowed("active")).toBe(true);
    expect(inviteRedeemAllowed("banned")).toBe(false);
    expect(inviteRedeemAllowed("left")).toBe(false);
    expect(inviteRedeemAllowed(null)).toBe(false);
  });
  test("new codes are 12 chars from the unambiguous alphabet", () => {
    for (let i = 0; i < 50; i++) expect(inviteCode()).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{12}$/);
  });
  test("invite cookie is Secure on https", () => {
    expect(src("src/pages/community/[slug]/join.astro")).toContain('secure: Astro.url.protocol === "https:"');
  });
});

describe("P1-9 quest withdraw", () => {
  test("owner + pending only", () => {
    expect(questWithdrawAllowed({ user_id: "u1", status: "pending" }, "u1")).toBe(true);
    expect(questWithdrawAllowed({ user_id: "u1", status: "approved" }, "u1")).toBe(false);
    expect(questWithdrawAllowed({ user_id: "u1", status: "pending" }, "u2")).toBe(false);
    expect(questWithdrawAllowed(null, "u1")).toBe(false);
  });
  test("review claim + withdraw are atomic guarded writes; points snapshot", () => {
    const g = src("plugins/community/src/gamification.ts");
    expect(g).toContain("WHERE id = ? AND status = 'pending'");
    expect(g).toContain("points_snapshot");
    expect(g).toContain("COALESCE(s.points_snapshot, q.points)");
  });
});

describe("P1-11 media CSP + private gate", () => {
  test("sandbox CSP on all media; private never shared-cached", () => {
    expect(mediaHeaders("image/svg+xml", false)["Content-Security-Policy"]).toBe("sandbox");
    expect(mediaHeaders("image/png", false)["Cache-Control"]).toBe("public, max-age=31536000, immutable");
    expect(mediaHeaders("image/png", true)["Cache-Control"]).toBe("private, max-age=300");
  });
  test("private media needs active member or staff", () => {
    expect(mediaAccessAllowed("private", "active", 10)).toBe(true);
    expect(mediaAccessAllowed("private", "left", 10)).toBe(false);
    expect(mediaAccessAllowed("private", "banned", 10)).toBe(false);
    expect(mediaAccessAllowed("private", null, 0)).toBe(false);
    expect(mediaAccessAllowed("private", null, 20)).toBe(true);
    expect(mediaAccessAllowed("public", null, 0)).toBe(true);
  });
});

describe("P1-12 rate-limit buckets + IP trust", () => {
  test("create-order and webhook have their own bindings", () => {
    expect(RATE_LIMITS.createOrder.binding).toBe("RL_CREATE_ORDER");
    expect(RATE_LIMITS.webhook.binding).toBe("RL_WEBHOOK");
    const bindings = Object.values(RATE_LIMITS).map((r) => r.binding);
    expect(new Set(bindings).size).toBe(bindings.length);
    expect(src("src/pages/api/community/plan.ts")).toContain('"createOrder"');
    expect(src("src/pages/api/payment.ts")).toContain("handlePaymentRequest");
  });
  test("x-forwarded-for is not trusted; cf-connecting-ip is", () => {
    const spoof = new Request("https://x.test", { headers: { "x-forwarded-for": "1.2.3.4" } });
    expect(clientIp(spoof)).toBe("unknown");
    const cf = new Request("https://x.test", { headers: { "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" } });
    expect(clientIp(cf)).toBe("5.6.7.8");
  });
});

describe("P1-7/10/14 flow wiring", () => {
  test("checkout GET creates nothing; creation is POST", () => {
    const co = src("src/pages/community/[slug]/checkout.astro");
    expect(co).not.toContain("createOrder(");
    expect(co).toContain('action: "create-order"');
    expect(co).toContain("payPath(orderId)"); // old order links -> payment page via public door
    const pay = src("plugins/payment/src/PayPage.astro");
    expect(pay).toContain("check_error"); // Moota outage surfaced
    expect(pay).toContain("Do <strong>not</strong>"); // expired: don't pay again
  });
  test("bank-not-configured blocks order; expired recovery in orders + admin", () => {
    const orders = src("plugins/payment/src/orders.ts");
    expect(orders).toContain("method !== \"unselected\" && !isHostedMethod(method) && !settings.bankConfigured");
    expect(orders).toContain("status IN ('pending', 'expired')");
    expect(src("plugins/payment/src/admin.tsx")).toContain("Mark paid (recovery)");
  });
  test("left member gets Rejoin, banned gets suspended note", () => {
    const layout = src("src/layouts/CommunityLayout.astro");
    expect(layout).toContain("REJOIN GROUP");
    expect(layout).toContain("Your membership is suspended");
  });
  test("AuthCard offers email magic link + legal line, no paragraph", () => {
    const card = src("src/components/community/AuthCard.astro");
    expect(card).toContain("/_emdash/api/auth/magic-link/send");
    expect(card).toContain("/_emdash/api/auth/signup/request");
    expect(card).not.toContain("allowed domain");
    expect(card).not.toContain("verification email");
    expect(card).not.toContain("auth__desc");
    expect(card).toContain('href="/terms"');
    expect(card).not.toContain("work or school email");
  });
});
