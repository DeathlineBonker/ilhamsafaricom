// @ts-ignore bun:test types are not in this project's tsconfig
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../src/schema";
import {
  contentFingerprint, countMentions, dryRunPreview, evaluateAutoMod,
  extractDomains, normalizeDomain, parseDomainList, DEFAULT_AUTOMOD,
} from "../src/automod";
import { checkRateLimits } from "../src/ratelimit";
import { raidJoinDecision, turnstileConfig, verifyTurnstile } from "../src/turnstile";
import { canonicalEmail, emailHash, ipHash } from "../src/evasion";
import { cacheHeadersFor, cacheTagsForPath } from "../src/seo";
import { readFileSync } from "node:fs";

const cfg = { ...DEFAULT_AUTOMOD, blockedDomains: ["spam.example"] };

describe("automod domains", () => {
  test("extracts scheme/www/bare domains, normalized", () => {
    expect(extractDomains("see https://www.Bit.LY/abc and spam.example/x and mail a@b.com"))
      .toEqual(expect.arrayContaining(["bit.ly", "spam.example"]));
    expect(normalizeDomain("*.Example.COM/path")).toBe("example.com");
    expect(normalizeDomain("not a domain")).toBeNull();
    expect(parseDomainList("a.com, https://b.co/x\na.com")).toEqual(["a.com", "b.co"]);
  });
  test("blocked domain + subdomain hold even trusted; shortener spares trusted", () => {
    expect(evaluateAutoMod("go sub.spam.example now", cfg, { trusted: true }).hold).toBe(true);
    expect(evaluateAutoMod("go bit.ly/abc", cfg).reasons.join()).toContain("shortener");
    expect(evaluateAutoMod("go bit.ly/abc", cfg, { trusted: true }).hold).toBe(false);
    expect(evaluateAutoMod("go bit.ly/abc", { ...cfg, holdShorteners: false }).hold).toBe(false);
    expect(evaluateAutoMod("spam.example", { ...cfg, enabled: false }).hold).toBe(false);
  });
  test("mention flood holds; emails are not mentions", () => {
    expect(countMentions("@a @bb mail x@y.com @ccc")).toBe(3);
    expect(evaluateAutoMod("@a @b @c @d @e @f hi", cfg).hold).toBe(true);
    expect(evaluateAutoMod("@a @b hi", cfg).hold).toBe(false);
    expect(evaluateAutoMod("@a @b @c @d @e @f", { ...cfg, mentionLimit: 0 }).hold).toBe(false);
  });
  test("duplicate fingerprint ignores case/punct/urls, short text exempt", () => {
    const a = contentFingerprint("Earn big with this amazing program today!! https://x.co/1");
    const b = contentFingerprint("earn big with this amazing program today https://y.co/2");
    expect(a).toBeTruthy(); expect(a).toBe(b);
    expect(contentFingerprint("short")).toBeNull();
    expect(evaluateAutoMod("whatever text here", cfg, { duplicate: true }).hold).toBe(true);
    expect(evaluateAutoMod("whatever text here", cfg, { duplicate: true, trusted: true }).hold).toBe(false);
  });
  test("dry-run combines watched words + automod, duplicate not faked", () => {
    const v = dryRunPreview({ text: "judi online di bit.ly/xyz @a @b @c @d @e @f",
      watchedWords: "judi online", config: cfg });
    expect(v.hold).toBe(true);
    expect(v.reasons.length).toBeGreaterThanOrEqual(3);
    expect(v.duplicateChecked).toBe(false);
    expect(dryRunPreview({ text: "halo semua, apa kabar hari ini?",
      watchedWords: "", config: cfg }).hold).toBe(false);
  });
});

describe("rate limit IP+account", () => {
  test("both buckets must pass; IP block reported", async () => {
    const seen: string[] = [];
    const env = { RL_WRITE: { limit: async ({ key }: { key: string }) => {
      seen.push(key); return { success: !key.startsWith("write:ip:") }; } } };
    const out = await checkRateLimits(env, "write", { userId: "u1", ip: "1.2.3.4" });
    expect(out.success).toBe(false);
    expect(out.limitedBy).toBe("ip");
    expect(seen.sort()).toEqual(["write:ip:1.2.3.4", "write:user:u1"]);
  });
  test("unknown IP skips IP bucket, account still limited", async () => {
    const out = await checkRateLimits({}, "join", { userId: `u-${Math.random()}`, ip: "unknown" });
    expect(out.success).toBe(true);
  });
});

describe("turnstile raid gate", () => {
  test("config needs both keys", () => {
    expect(turnstileConfig({ TURNSTILE_SITE_KEY: "s" })).toBeNull();
    expect(turnstileConfig({ TURNSTILE_SECRET_KEY: "x" })).toBeNull();
    expect(turnstileConfig({ TURNSTILE_SITE_KEY: "s", TURNSTILE_SECRET_KEY: "x" }))
      .toEqual({ siteKey: "s", secretKey: "x" });
  });
  test("decision matrix", () => {
    expect(raidJoinDecision({ raidMode: false, staff: false, configured: false, verified: false })).toBe("allow");
    expect(raidJoinDecision({ raidMode: true, staff: true, configured: false, verified: false })).toBe("allow");
    expect(raidJoinDecision({ raidMode: true, staff: false, configured: false, verified: false })).toBe("paused");
    expect(raidJoinDecision({ raidMode: true, staff: false, configured: true, verified: false })).toBe("needs-turnstile");
    expect(raidJoinDecision({ raidMode: true, staff: false, configured: true, verified: true })).toBe("allow");
  });
  test("verify fails closed on missing/rejected/network", async () => {
    const c = { siteKey: "s", secretKey: "x" };
    expect((await verifyTurnstile(c, "", "1.2.3.4")).ok).toBe(false);
    const no = async () => new Response(JSON.stringify({ success: false }));
    expect(await verifyTurnstile(c, "tok", "1.2.3.4", no as never))
      .toEqual({ ok: false, reason: "rejected" });
    const yes = async () => new Response(JSON.stringify({ success: true }));
    expect((await verifyTurnstile(c, "tok", "1.2.3.4", yes as never)).ok).toBe(true);
    const boom = async () => { throw new Error("net"); };
    expect(await verifyTurnstile(c, "tok", "1.2.3.4", boom as never))
      .toEqual({ ok: false, reason: "verify-unavailable" });
  });
});

describe("evasion hashing", () => {
  test("canonical email folds gmail dots/plus/googlemail", () => {
    expect(canonicalEmail("A.B+spam@GoogleMail.com")).toBe("ab@gmail.com");
    expect(canonicalEmail("User+tag@Example.com")).toBe("user@example.com");
    expect(canonicalEmail("nope")).toBe("");
  });
  test("hashes match across dodge spellings, differ across people", async () => {
    expect(await emailHash("a.b+x@gmail.com")).toBe(await emailHash("ab@googlemail.com"));
    expect(await emailHash("ab@gmail.com")).not.toBe(await emailHash("ac@gmail.com"));
    expect(await ipHash("unknown")).toBe("");
    expect(await ipHash("1.2.3.4")).toBe(await ipHash("1.2.3.4"));
  });
});

describe("cache accuracy headers", () => {
  test("anonymous public gets s-maxage + tags; personalized never shared", () => {
    // Root paths never shared: one Worker, website homepage and
    // community feed share "/" across hostnames (Fase 1B).
    for (const pathname of ["/", "/community/sdq", "/community/sdq/"])
      expect(cacheHeadersFor({ visibility: "public", loggedIn: false, pathname })["Cache-Control"])
        .toBe("private, no-store");
    const pub = cacheHeadersFor({ visibility: "public", loggedIn: false, pathname: "/community/sdq/classroom" });
    expect(pub["Cache-Control"]).toContain("s-maxage=30");
    expect(pub["Cache-Tag"]).toContain("community-classroom");
    expect(pub["CDN-Cache-Control"]).toBe(pub["Cache-Control"]);
    // Anonymous search is edge-cacheable full-answer; q is not
    // personalized for visitors.
    const search = cacheHeadersFor({ visibility: "public", loggedIn: false,
      pathname: "/community/sdq/search", searchParams: new URLSearchParams("q=community") });
    expect(search["Cache-Control"]).toContain("s-maxage=30");
    expect(search["Cache-Tag"]).toContain("community-search");
    for (const input of [
      { visibility: "public", loggedIn: true, pathname: "/community/sdq" },
      { visibility: "public", loggedIn: true, pathname: "/community/sdq/search" },
      { visibility: "private", loggedIn: false, pathname: "/community/sdq" },
      { visibility: "private", loggedIn: false, pathname: "/community/sdq/search" },
      { visibility: "public", loggedIn: false, pathname: "/community/sdq",
        searchParams: new URLSearchParams("welcome=1") },
      { visibility: "public", loggedIn: false, pathname: "/community/sdq", setCookie: true },
    ]) expect(cacheHeadersFor(input)["Cache-Control"]).toBe("private, no-store");
    expect(cacheTagsForPath("/community/sdq/feed/hello")).toContain("community-post");
  });
  test("no Cache API middleware (PR #134 regression guard)", () => {
    const mw = readFileSync(new URL("../../../src/middleware.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    expect(mw).not.toContain("caches.default");
    expect(mw).not.toContain("caches.open");
    // Signed-in serve-time bypass + per-hostname variant:
    // Vary Host, Cookie on shared responses (one Worker, two hosts).
    expect(mw).toContain('"Vary", "Host, Cookie"');
  });
  test("edge cache route rules cover visitor surfaces only", () => {
    const cfg = readFileSync(new URL("../../../astro.config.mjs", import.meta.url), "utf8");
    expect(cfg).toContain("cacheCloudflare()");
    for (const route of ["/community/[slug]", "/community/[slug]/plans",
      "/community/[slug]/about", "/community/[slug]/search"])
      expect(cfg).toContain(`"${route}"`);
    for (const route of ["/community/[slug]/manage", "/community/[slug]/profile",
      "/community/[slug]/checkout", "/community/[slug]/notifications"])
      expect(cfg).not.toContain(`"${route}"`);
    const wrangler = readFileSync(new URL("../../../wrangler.jsonc", import.meta.url), "utf8");
    expect(wrangler).toContain('"cache": { "enabled": true }');
  });
});

describe("schema v23", () => {
  test("migration carries automod/signals/fts", () => {
    const src = readFileSync(new URL("../src/schema.ts", import.meta.url), "utf8");
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45); // floor; exact owner schema.test.ts
    for (const needle of ["automod_blocked_domains", "content_fingerprint",
      "community_identity_signals", "community_review_signals", "evasion_review",
      "community_courses_fts", "idx_profiles_display_name",
      "DROP TRIGGER IF EXISTS trg_comments_fts_insert"])
      expect(src).toContain(needle);
  });
});
