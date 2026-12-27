// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import {
  COMMUNITY_PATH, COMMUNITY_PRODUCTION_HOSTNAME,
  COMMUNITY_STAGING_HOSTNAME, communityHostRoute, communityLinkBase,
  communityOrigin, isCommunityHostname, shortPath,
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
  test("long prefix redirects short, query intact", () => {
    expect(route(`${HOST}${COMMUNITY_PATH}`)).toEqual({ kind: "redirect", location: "/" });
    expect(route(`${HOST}${COMMUNITY_PATH}/join?ref=CE1E4F98`)).toEqual({
      kind: "redirect", location: "/join?ref=CE1E4F98",
    });
    expect(route(`${HOST}${COMMUNITY_PATH}/classroom/x?lesson=y`)).toEqual({
      kind: "redirect", location: "/classroom/x?lesson=y",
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
      kind: "redirect", location: "/join?ref=X",
    });
  });
  test("favicon.ico serves SDQ on community host, manifests pass through", () => {
    for (const host of [HOST, PROD]) {
      expect(route(`${host}/favicon.ico`)).toEqual({
        kind: "rewrite",
        pathname: "/brand/sdq-icon-2026-12-27-favicon-32.png",
      });
      expect(route(`${host}/manifest-community.webmanifest`)).toBeNull();
      // Personal manifest rewrites to community manifest (1C).
      expect(route(`${host}/manifest.webmanifest`)).toEqual({
        kind: "rewrite", pathname: "/manifest-community.webmanifest",
      });
      // Legal pages pass through at root (OAuth consent, 1C).
      expect(route(`${host}/privacy`)).toBeNull();
      expect(route(`${host}/terms`)).toBeNull();
    }
    // Website host keeps the static IS favicon.ico untouched.
    expect(route("https://dev.ilhamsafari.com/favicon.ico")).toBeNull();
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
