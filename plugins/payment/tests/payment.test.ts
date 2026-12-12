// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { formatIdr, hmacSha256Hex, matchMutations, parseMutations, verifyWebhookSignature } from "../src/moota";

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
