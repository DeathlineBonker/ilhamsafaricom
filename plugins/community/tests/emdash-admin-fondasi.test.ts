// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const mw = readFileSync(new URL("../../../src/middleware.ts", import.meta.url), "utf8");

describe("EmDash admin tanpa intervensi community", () => {
  test("admin is never a community intent/SSO landing", () => {
    expect(mw).toContain("return SSO_LANDING_PAGES.has(pathname);");
    expect(mw).not.toContain(
      "return ADMIN_HTML.test(pathname) && !AUTH_PAGES.test(pathname);",
    );
  });

  test("subscriber is never bounced to the community", () => {
    expect(mw).not.toContain("subscriber-admin-bounce");
    expect(mw).not.toContain("context.redirect(COMMUNITY_PATH");
    expect(mw).not.toContain("notice=admin-staff-only");
  });

  test("EmDash logout is not hooked by community code", () => {
    expect(mw).not.toContain('pathname === "/_emdash/api/auth/logout"');
    expect(mw).toContain('pathname === "/api/auth/sign-out"');
  });

  test("subscriber gets a 403 reason page in EmDash, no forced community link", () => {
    expect(mw).not.toContain("[b0-auth]"); // B0 diagnostics deleted (mega D1)
    // Security-copy reason: the 403 must say the dashboard is
    // team-only (two doors separate); exact sentence free.
    expect(/admin dashboard is for the internal team only/i.test(mw)).toBe(true);
    expect(/status:\s*403/.test(mw)).toBe(true);
    expect(mw).not.toContain("Go to the community");
  });

  test("403 copy names admin account or this deployment's email domain", () => {
    // Domain follows the hostname (dev.example.com -> example.com),
    // never a hardcoded domain, so a copy for another client is correct.
    expect(/sign in with the admin account or an @\$\{teamDomain\}/i.test(mw)).toBe(true);
    expect(/context\.url\.hostname\.split/.test(mw)).toBe(true);
    expect(mw).not.toContain("@ilhamsafari.com");
  });
});

describe("stale session cookie self-heal", () => {
  test("only auth pages, GET|HEAD, and no user", () => {
    expect(mw).toContain("AUTH_PAGES.test(pathname) && !user");
    expect(mw).toContain('context.request.method === "GET"');
    expect(mw).toContain('context.request.method === "HEAD"');
    expect(mw).not.toContain("b0Log"); // B0 diagnostics deleted (mega D1)
  });

  test("exact cookie names, __Host- clears Path=/ Secure without Domain", () => {
    expect(mw).toContain('name === "astro-session"');
    expect(mw).toContain('name === "__Host-astro-session"');
    expect(mw).toContain(
      "`${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`",
    );
    expect(mw).not.toContain('raw.includes(`${n}=`)');
  });
});

describe("EmDash upgrade guard: official surface only, no monkey patch", () => {
  const root = new URL("../../../", import.meta.url);
  const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

  test("403 page is our middleware, EmDash itself is never patched", () => {
    expect(existsSync(new URL("patches", root))).toBe(false);
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.patchedDependencies).toBeUndefined();
    expect(pkg.scripts?.postinstall ?? "").not.toContain("patch");
    expect(mw).toContain("Admin dashboard is for the internal team only");
  });

  test("session cookie naming stays the documented EmDash default", () => {
    // Docs (authentication guide): production __Host-astro-session, dev
    // astro-session, unless astro config overrides session.cookie
    // name/domain/path/secure. Our self-heal relies on that naming, so
    // config may only set maxAge; an override must fail here first.
    const cfg = read("astro.config.mjs");
    const cookie = cfg.match(/cookie:\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(cookie).toContain("maxAge");
    expect(cookie).not.toMatch(/name\s*:/);
    expect(cookie).not.toMatch(/domain\s*:/);
    expect(cookie).not.toMatch(/path\s*:/);
    expect(cookie).not.toMatch(/secure\s*:/);
  });

  test("subscriber role value still matches @emdash-cms/auth Role", () => {
    const types = read("node_modules/@emdash-cms/auth/src/types.ts");
    const upstream = Number(types.match(/SUBSCRIBER:\s*(\d+)/)?.[1]);
    const constants = read("plugins/community/src/constants.ts");
    const ours = Number(constants.match(/SUBSCRIBER_ROLE\s*=\s*(\d+)/)?.[1]);
    expect(upstream).toBeGreaterThan(0);
    expect(ours).toBe(upstream);
  });
});
