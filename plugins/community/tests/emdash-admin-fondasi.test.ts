// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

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
    expect(mw).toContain("subscriber-admin-reason-page");
    expect(mw).toContain("Admin dashboard is for the internal team only");
    expect(mw).toContain("status: 403");
    expect(mw).not.toContain("Go to the community");
  });

  test("403 copy names admin account or this deployment's email domain", () => {
    // Domain follows the hostname (dev.example.com -> example.com),
    // never a hardcoded domain, so a copy for another client is correct.
    expect(mw).toContain("sign in with the admin account or an @${teamDomain} email account");
    expect(mw).toContain("context.url.hostname.split");
    expect(mw).not.toContain("@ilhamsafari.com");
  });
});

describe("stale session cookie self-heal", () => {
  test("only auth pages, GET|HEAD, and no user", () => {
    expect(mw).toContain("AUTH_PAGES.test(pathname) && !user");
    expect(mw).toContain('context.request.method === "GET"');
    expect(mw).toContain('context.request.method === "HEAD"');
    expect(mw).toContain("stale-session-cleared");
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
