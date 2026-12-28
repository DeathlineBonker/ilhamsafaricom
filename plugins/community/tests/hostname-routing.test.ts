// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  COMMUNITY_PATH, COMMUNITY_PRODUCTION_HOSTNAME,
  COMMUNITY_STAGING_HOSTNAME, communityHostRoute, communityLinkBase,
  communityOrigin, isCommunityHostname, legacyCommunityRedirect,
  shortPath, shortenCommunityLocation,
} from "../src/constants";

/** Fase 1 hostname door: sdq-dev.nulis.in short paths rewrite to
 *  the community routes, the long prefix redirects short with the
 *  query intact, every other host and global route is untouched
 *  (so the website locale redirect can never claim this host). */
const route = (u: string) => communityHostRoute(new URL(u));
const HOST = `https://${COMMUNITY_STAGING_HOSTNAME}`;

describe("community hostname routing", () => {
  test("root and tabs rewrite to community paths", () => {
    expect(route(`${HOST}/`)).toEqual({ kind: "rewrite", pathname: COMMUNITY_PATH });
    expect(route(`${HOST}/classroom`)).toEqual({
      kind: "rewrite", pathname: `${COMMUNITY_PATH}/classroom`,
    });
    expect(route(`${HOST}/join?ref=ABC`)).toEqual({
      kind: "rewrite", pathname: `${COMMUNITY_PATH}/join`,
    });
  });
  test("long prefix redirects short, query intact, staging 302", () => {
    expect(route(`${HOST}${COMMUNITY_PATH}`)).toEqual({
      kind: "redirect", location: "/", status: 302,
    });
    expect(route(`${HOST}${COMMUNITY_PATH}/join?ref=CE1E4F98`)).toEqual({
      kind: "redirect", location: "/join?ref=CE1E4F98", status: 302,
    });
    expect(route(`${HOST}${COMMUNITY_PATH}/classroom/x?lesson=y`)).toEqual({
      kind: "redirect", location: "/classroom/x?lesson=y", status: 302,
    });
  });
  test("global routes pass through untouched", () => {
    for (const path of [
      "/api/auth/callback/google", "/api/community/mcp",
      "/oauth/authorize", "/.well-known/oauth-authorization-server",
      "/robots.txt", "/sitemap.xml", "/brand/og-community.jpg",
      "/pay/order1", "/_emdash/admin",
    ]) expect(route(`${HOST}${path}`)).toBeNull();
  });
  test("website hostnames are never claimed", () => {
    for (const host of ["dev.ilhamsafari.com", "ilhamsafari.com", "www.ilhamsafari.com"]) {
      expect(isCommunityHostname(host)).toBe(false);
      expect(route(`https://${host}/`)).toBeNull();
      expect(route(`https://${host}${COMMUNITY_PATH}/join?ref=X`)).toBeNull();
    }
    expect(isCommunityHostname(COMMUNITY_STAGING_HOSTNAME)).toBe(true);
  });
});

describe("brand hostname (Fase 1B)", () => {
  const PROD = `https://${COMMUNITY_PRODUCTION_HOSTNAME}`;
  test("production hostname routes exactly like staging", () => {
    expect(isCommunityHostname(COMMUNITY_PRODUCTION_HOSTNAME)).toBe(true);
    expect(route(`${PROD}/`)).toEqual({ kind: "rewrite", pathname: COMMUNITY_PATH });
    expect(route(`${PROD}/classroom`)).toEqual({
      kind: "rewrite", pathname: `${COMMUNITY_PATH}/classroom`,
    });
    expect(route(`${PROD}${COMMUNITY_PATH}/join?ref=X`)).toEqual({
      kind: "redirect", location: "/join?ref=X", status: 301,
    });
  });
  test("manifest/favicon served by worker per hostname, not routed", () => {
    for (const host of [HOST, PROD]) {
      // Worker intercepts these paths before routing (static public
      // files leaked the personal manifest, Fase 1C miss).
      expect(route(`${host}/favicon.ico`)).toEqual({
        kind: "rewrite", pathname: `${COMMUNITY_PATH}/favicon.ico`,
      });
      expect(route(`${host}/privacy`)).toBeNull();
      expect(route(`${host}/terms`)).toBeNull();
    }
  });
  test("shortPath, origin and link base share one hostname door", () => {
    expect(shortPath(COMMUNITY_PATH)).toBe("/");
    expect(shortPath(`${COMMUNITY_PATH}/classroom`)).toBe("/classroom");
    expect(shortPath(`${COMMUNITY_PATH}?post=x`)).toBe("/?post=x");
    expect(shortPath("/terms")).toBe("/terms");
    expect(communityOrigin(COMMUNITY_STAGING_HOSTNAME))
      .toBe(`https://${COMMUNITY_STAGING_HOSTNAME}`);
    expect(communityOrigin("ilhamsafari.com")).toBe(PROD);
    expect(communityLinkBase(COMMUNITY_PRODUCTION_HOSTNAME)).toBe("");
    expect(communityLinkBase("dev.ilhamsafari.com")).toBe(COMMUNITY_PATH);
  });
});

describe("redirect Location shortening (Pola C)", () => {
  const req = `${HOST}/manage`;
  test("guest /manage: one hop, short sign-in + short returnTo", () => {
    expect(shortenCommunityLocation(
      `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/manage`)}`,
      req,
    )).toBe("/sign-in?returnTo=%2Fmanage");
  });
  test("absolute own-host and bare community path shorten", () => {
    expect(shortenCommunityLocation(`${HOST}${COMMUNITY_PATH}/about`, req))
      .toBe("/about");
    expect(shortenCommunityLocation(`${COMMUNITY_PATH}?notice=manage-staff`, req))
      .toBe("/?notice=manage-staff");
    expect(shortenCommunityLocation(
      `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(`${COMMUNITY_PATH}/quests?x=1`)}`,
      req,
    )).toBe("/sign-in?returnTo=%2Fquests%3Fx%3D1");
  });
  test("external and non-community Locations pass through untouched", () => {
    const google = "https://accounts.google.com/o/oauth2/v2/auth"
      + "?redirect_uri=https%3A%2F%2Fsdq-dev.nulis.in%2Fapi%2Fauth%2Fcallback%2Fgoogle";
    expect(shortenCommunityLocation(google, req)).toBe(google);
    expect(shortenCommunityLocation("/terms", req)).toBe("/terms");
    expect(shortenCommunityLocation("/community/other/sign-in", req))
      .toBe("/community/other/sign-in");
    expect(shortenCommunityLocation("not a url ::", req)).toBe("not a url ::");
  });
});

describe("legacy website address (Fase 2B)", () => {
  const legacy = (u: string) => legacyCommunityRedirect(new URL(u));
  test("old address 301 target: short path, referral query intact", () => {
    expect(legacy("https://ilhamsafari.com/community/sdq"))
      .toBe(`https://${COMMUNITY_PRODUCTION_HOSTNAME}/`);
    expect(legacy("https://ilhamsafari.com/community/sdq/join?ref=CE1E4F98"))
      .toBe(`https://${COMMUNITY_PRODUCTION_HOSTNAME}/join?ref=CE1E4F98`);
    expect(legacy("https://www.ilhamsafari.com/community/sdq/classroom/x?lesson=y"))
      .toBe(`https://${COMMUNITY_PRODUCTION_HOSTNAME}/classroom/x?lesson=y`);
  });
  test("website, staging demo and lookalike paths untouched", () => {
    for (const u of [
      "https://ilhamsafari.com/", "https://ilhamsafari.com/id",
      "https://ilhamsafari.com/contact",
      "https://ilhamsafari.com/community/sdqx",
      "https://dev.ilhamsafari.com/community/sdq/join?ref=X",
      `https://${COMMUNITY_STAGING_HOSTNAME}/community/sdq`,
      `https://${COMMUNITY_PRODUCTION_HOSTNAME}/community/sdq`,
    ]) expect(legacy(u)).toBeNull();
  });
});

describe("Fase 2C-2 personal deployment routing", () => {
  test("personal hostname is never a community hostname", () => {
    expect(isCommunityHostname("dev.ilhamsafari.com")).toBe(false);
    expect(isCommunityHostname("ilhamsafari.com")).toBe(false);
    expect(route("https://dev.ilhamsafari.com/")).toBeNull();
  });
  test("worker 404s community routes on personal deployment", () => {
    const worker = readFileSync(new URL("../../../src/worker.ts", import.meta.url), "utf8");
    expect(worker).toContain('deployment === "personal"');
    expect(worker).toContain('"/api/community/"');
  });
});
