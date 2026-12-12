// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { formatIdr, hmacSha256Hex, matchMutations, parseMutations, verifyWebhookSignature } from "../src/moota";
import { availableMethods, validateSnapshot } from "../src/api";

describe("moota matching", () => {
  test("parses webhook array and matches exact total credit only", () => {
    const muts = parseMutations([
      { account_number: "1", amount: 150123, type: "CR", mutation_id: "a" },
      { account_number: "1", amount: 150124, type: "DB", mutation_id: "b" },
      { amount: "bad", type: "CR" },
    ]);
    expect(muts.length).toBe(2);
    const matched = matchMutations(
      [{ id: "o1", total: 150123 }, { id: "o2", total: 150124 }], muts);
    expect(matched.map((m) => m.order.id)).toEqual(["o1"]);
  });
  test("one mutation cannot pay two orders", () => {
    const muts = parseMutations([{ amount: 100, type: "CR", mutation_id: "x" }]);
    expect(matchMutations([{ id: "a", total: 100 }, { id: "b", total: 100 }], muts).length).toBe(1);
  });
  test("webhook signature HMAC-SHA256", async () => {
    const body = JSON.stringify([{ amount: 100, type: "CR" }]);
    const sig = await hmacSha256Hex("secret", body);
    expect(await verifyWebhookSignature("secret", body, sig)).toBe(true);
    expect(await verifyWebhookSignature("secret", body, "0".repeat(64))).toBe(false);
    expect(await verifyWebhookSignature("", body, sig)).toBe(false);
  });
  test("formatIdr", () => { expect(formatIdr(150123)).toContain("150"); });
});

describe("P0 mutation replay guard", () => {
  const order = {
    id: "o1", total: 150123,
    created_at: "2026-12-12T10:00:00.000Z", expires_at: "2026-12-13T10:00:00.000Z",
  };
  const mut = (over: object) => ({
    account_number: "1234567890", amount: 150123, type: "CR",
    mutation_id: "m1", date: "2026-12-12T11:00:00.000Z", ...over,
  });
  test("fresh in-window mutation matches", () => {
    expect(matchMutations([order], [mut({})]).length).toBe(1);
  });
  test("already-consumed mutation_id never pays again", () => {
    expect(matchMutations([order], [mut({})], { usedMutationIds: new Set(["m1"]) }).length).toBe(0);
  });
  test("old mutation cannot pay a future order (replay)", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-01T11:00:00.000Z" })]).length).toBe(0);
  });
  test("mutation after expiry does not match; missing date rejected", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-14T11:00:00.000Z" })]).length).toBe(0);
    expect(matchMutations([order], [mut({ date: undefined })]).length).toBe(0);
  });
  test("account mismatch rejected, formatted account accepted", () => {
    expect(matchMutations([order], [mut({ account_number: "999" })], { accountNumber: "1234567890" }).length).toBe(0);
    expect(matchMutations([order], [mut({})], { accountNumber: "1234-5678-90" }).length).toBe(1);
  });
  test("space-separated Moota date parses", () => {
    expect(matchMutations([order], [mut({ date: "2026-12-12 11:00:00" })]).length).toBe(1);
  });
});

describe("P1-7 late-payment recovery window", () => {
  const expired = {
    id: "o1", total: 150123,
    created_at: "2026-12-10T10:00:00.000Z", expires_at: "2026-12-11T10:00:00.000Z",
  };
  const mut = (date: string) => ({
    account_number: "1234567890", amount: 150123, type: "CR", mutation_id: "late1", date,
  });
  const grace = { lateGraceMs: 72 * 3600_000 };
  test("transfer 2 days after expiry still pays its expired order", () => {
    expect(matchMutations([expired], [mut("2026-12-13T10:00:00.000Z")], grace).length).toBe(1);
  });
  test("transfer beyond 72h grace does not auto-match (admin recovery)", () => {
    expect(matchMutations([expired], [mut("2026-12-15T10:00:00.000Z")], grace).length).toBe(0);
  });
  test("without grace, post-expiry still rejected (P0 window intact)", () => {
    expect(matchMutations([expired], [mut("2026-12-12T10:00:00.000Z")]).length).toBe(0);
  });
  test("pending order wins a mutation over an expired one (order matters)", () => {
    const pending = { ...expired, id: "o2", created_at: "2026-12-12T09:00:00.000Z", expires_at: "2026-12-13T09:00:00.000Z" };
    const matched = matchMutations([pending, expired], [mut("2026-12-12T10:00:00.000Z")], grace);
    expect(matched.map((m) => m.order.id)).toEqual(["o2"]);
  });
});

describe("Stage 1 method selection + snapshot", () => {
  test("no bank = no methods; bank only = manual; +moota = both, automatic first", () => {
    expect(availableMethods({ bankConfigured: false, mootaConfigured: true })).toEqual([]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: false }).map(m => m.id)).toEqual(["manual-bank"]);
    expect(availableMethods({ bankConfigured: true, mootaConfigured: true }).map(m => m.id)).toEqual(["moota", "manual-bank"]);
  });
  test("snapshot validates price and cleans benefits", () => {
    const s = validateSnapshot({ sourcePlugin: "community", productRef: "premium", title: "Premium membership", benefits: [" A ", "", "B"], periodLabel: "1 year", amountIdr: 100000 });
    expect(s.benefits).toEqual(["A", "B"]);
    expect(() => validateSnapshot({ sourcePlugin: "c", productRef: "x", title: "X", benefits: [], amountIdr: 0 })).toThrow();
  });
});
