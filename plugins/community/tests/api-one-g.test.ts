// Kontrak G §3a guard: one API owner (src/lib/api.ts), one envelope,
// one CSRF guard, one sign-out. Inventory allowlists only shrink —
// a new raw fetch / CSRF literal / locals.user read fails here.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  apiFail, apiOk, apiResult, csrfGuard, readEnvelope, signOutMemberDoor,
} from "../../../src/lib/api";

const ROOT = new URL("../../../", import.meta.url).pathname;
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(astro|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const codeOnly = (t: string) => t
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const files = [
  ...walk(join(ROOT, "src")),
  ...walk(join(ROOT, "plugins/community/src")),
  ...walk(join(ROOT, "plugins/payment/src")),
  ...walk(join(ROOT, "plugins/email-inbox/src")),
].map((p) => ({ rel: relative(ROOT, p), code: codeOnly(readFileSync(p, "utf8")) }));

describe("envelope one shape", () => {
  test("apiOk/apiFail/apiResult", async () => {
    expect(await apiOk({ a: 1 }).json()).toEqual({ success: true, data: { a: 1 } });
    const fail = apiFail("Nope", 403, { code: "X" });
    expect(fail.status).toBe(403);
    expect(await fail.json()).toEqual({ success: false, error: { code: "X", message: "Nope" } });
    // Handler verdict ok:false becomes success:false, never a 200 lie.
    const verdict = apiResult({ ok: false, error: "Owner cannot leave" }, 403);
    expect(verdict.status).toBe(403);
    expect(await verdict.json()).toEqual(
      { success: false, error: { message: "Owner cannot leave" } });
    expect(await apiResult({ ok: true, id: "1" }).json())
      .toEqual({ success: true, data: { ok: true, id: "1" } });
  });
  test("readEnvelope: success needs HTTP ok AND success:true", async () => {
    const ok = await readEnvelope(apiOk({ n: 2 }));
    expect(ok).toEqual({ ok: true, status: 200, data: { n: 2 }, error: null });
    const lying = await readEnvelope(new Response(
      JSON.stringify({ success: false, error: { message: "Held" } }), { status: 200 }));
    expect(lying.ok).toBe(false);
    expect(lying.error).toBe("Held");
    const junk = await readEnvelope(new Response("<html>", { status: 502 }), "Fallback");
    expect(junk).toEqual({ ok: false, status: 502, data: null, error: "Fallback" });
  });
  test("csrfGuard: header + same-origin Origin", () => {
    const req = (headers: Record<string, string>) =>
      new Request("https://example.com/api/x", { method: "POST", headers });
    expect(csrfGuard(req({}))?.status).toBe(403);
    expect(csrfGuard(req({ "X-EmDash-Request": "1", Origin: "https://evil.example" }))?.status)
      .toBe(403);
    expect(csrfGuard(req({ "X-EmDash-Request": "1", Origin: "https://example.com" })))
      .toBeNull();
    expect(csrfGuard(req({ "X-EmDash-Request": "1" }))).toBeNull();
  });
});

describe("sign-out closes the member door only, honest on failure", () => {
  const fake = (statuses: Record<string, number>, calls: string[]) =>
    (async (path: string) => {
      calls.push(path);
      return new Response(null, { status: statuses[path] ?? 200 });
    }) as typeof fetch;
  test("only /api/auth/sign-out called; EmDash logout NOT called", async () => {
    const calls: string[] = [];
    await signOutMemberDoor({ memberSession: true, fetchFn: fake({}, calls) });
    expect(calls).toEqual(["/api/auth/sign-out"]);
    expect(calls).not.toContain("/_emdash/api/auth/logout?redirect=/");
  });
  test("no member session: member door still attempted; 401 = already closed", async () => {
    const calls: string[] = [];
    await signOutMemberDoor({
      memberSession: false,
      fetchFn: fake({ "/api/auth/sign-out": 401 }, calls),
    });
    expect(calls).toEqual(["/api/auth/sign-out"]);
  });
  test("403 = already closed, not failure", async () => {
    const calls: string[] = [];
    await signOutMemberDoor({
      memberSession: true,
      fetchFn: fake({ "/api/auth/sign-out": 403 }, calls),
    });
    expect(calls).toEqual(["/api/auth/sign-out"]);
  });
  test("member failure throws (no fake redirect), EmDash untouched", async () => {
    const calls: string[] = [];
    await expect(signOutMemberDoor({
      memberSession: true,
      fetchFn: fake({ "/api/auth/sign-out": 500 }, calls),
    })).rejects.toThrow("may still be signed in");
    expect(calls).toEqual(["/api/auth/sign-out"]);
  });
  test("network failure propagates (no fake signed-out)", async () => {
    await expect(signOutMemberDoor({
      memberSession: true,
      fetchFn: (async () => { throw new Error("offline"); }) as typeof fetch,
    })).rejects.toThrow("offline");
  });
});

describe("inventory: fetch/CSRF/locals.user only in declared owners", () => {
  test("raw fetch( only in the owner + declared navigation fetches", () => {
    // Navigation/fragment/prefetch fetches are not API actions
    // (Kontrak G §3a.1 allowlist; counts only shrink).
    const allowed: Record<string, number> = {
      "src/lib/api.ts": 1, // the owner
      "src/layouts/CommunityLayout.astro": 1, // post fragment
      "plugins/community/src/tab-nav.ts": 1, // LT-17 tab HTML warm/loader
      "src/components/community/CommentThread.astro": 1, // comment partial
      "src/pages/community/[slug]/about.astro": 1, // reviews load-more fragment (pagination phase 1)
      "plugins/email-inbox/src/admin.tsx": 1, // EmDash admin host door, outside G §4
      "src/worker.ts": 1, // www->apex 301 handler declaration, not a raw fetch call
    };
    const offenders: string[] = [];
    for (const f of files) {
      const n = (f.code.match(/(?<![\w.])fetch\(/g) ?? []).length;
      if (n > (allowed[f.rel] ?? 0)) offenders.push(`${f.rel}:${n}`);
    }
    expect(offenders).toEqual([]);
  });
  test("CSRF literal only in the owner + payment generic boundary", () => {
    const allowed = new Set([
      "src/lib/api.ts", // CSRF_HEADER definition
      "plugins/payment/src/public.ts", // generic service: same shape, no host import
      "plugins/email-inbox/src/admin.tsx", // EmDash admin host convention, outside G §4
    ]);
    const offenders = files
      .filter((f) => f.code.includes("X-EmDash-Request") && !allowed.has(f.rel))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
  test("locals.user classification locked (community bypass stays zero)", () => {
    // Declared reads: identity owner, public EmDash chrome, internal
    // EmDash doors. Any new reader must be classified here first.
    const declared = [
      "src/components/PageView.astro",
      "src/pages/api/connected-apps.ts",
      "src/pages/api/mailketing-settings.ts",
      "src/pages/community/[slug]/sign-in.astro",
      "src/pages/id/index.astro",
      "src/pages/index.astro",
      "src/pages/sso/[app].ts",
    ];
    const actual = files
      .filter((f) => /(?:Astro\.)?locals\.user/.test(f.code))
      .map((f) => f.rel).sort();
    expect(actual).toEqual(declared.sort());
  });
  test("Escape: viewer via dialog owner, ResourcePicker on the stack, no own handler", () => {
    // Acceptance fix 2026-12-24: viewer is a real <dialog> opened through
    // the dialog owner (top layer above the post modal), so Escape comes
    // from that owner, not a viewer pushEscape registration. ResourcePicker
    // is not a dialog and stays on the escape stack directly.
    const viewer = files.find((x) => x.rel === "plugins/community/src/media/viewer.ts")!;
    expect(viewer.code).toContain("openDialog");
    expect(viewer.code).toContain("closeDialog");
    expect(viewer.code).not.toContain("pushEscape");
    expect(viewer.code).not.toContain('key === "Escape"');
    const picker = files.find((x) => x.rel === "plugins/community/src/admin/ResourcePicker.tsx")!;
    expect(picker.code).toContain("pushEscape");
    expect(picker.code).not.toContain('key === "Escape"');
  });
  test("sign-out: layouts call the one implementation, never the endpoints", () => {
    for (const rel of ["src/layouts/Base.astro", "src/layouts/CommunityLayout.astro"]) {
      const f = files.find((x) => x.rel === rel)!;
      expect(f.code, rel).toContain("signOutMemberDoor");
      expect(f.code, rel).not.toContain("/api/auth/sign-out");
      expect(f.code, rel).not.toContain("/_emdash/api/auth/logout");
    }
  });
});
