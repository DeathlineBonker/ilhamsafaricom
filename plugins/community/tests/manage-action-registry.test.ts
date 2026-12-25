// Guard permanen satu pemilik action Manage (contract
// 2026-12-25): MANAGE_ACTIONS di rules.ts adalah satu-satunya
// daftar action per route. Test ini memindai literal action yang
// dikirim tab admin (client) dan yang di-branch handler dispatch,
// lalu membuktikan keduanya subset registry, setiap action
// registry punya handler (atau fallthrough bernama), dan tidak
// ada route tanpa schema selain payment-desk (milik payment).
// Action baru yang lupa satu tempat = merah di sini, bukan bug
// live seperti set-role / events get / quests get.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  MANAGE_ACTIONS,
  analyticsInputSchema,
  categoryInputSchema,
  classroomInputSchema,
  eventInputSchema,
  inviteInputSchema,
  membersInputSchema,
  moderationInputSchema,
  moderationQueueInputSchema,
  overviewInputSchema,
  questInputSchema,
  resourceInputSchema,
  summaryInputSchema,
  tierInputSchema,
} from "../src/rules";
import { MANAGE_ROUTE_REGISTRY, MANAGE_ROUTES } from "../src/manage-routes";
import { MEMBERSHIP_ROLES } from "../src/identity";

const read = (p: string) =>
  readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

type ActionMap = Map<string, Set<string>>;
const add = (map: ActionMap, route: string, action: string) => {
  if (!map.has(route)) map.set(route, new Set());
  map.get(route)!.add(action);
};

/** Action literals inside one call body snippet: action: "x" and
 *  action: cond ? "x" : "y". Dynamic action: variable is skipped
 *  here and covered by the named dynamic callers below. */
function bodyActions(snippet: string): string[] {
  const m = snippet.match(/action:\s*([^,}]+)/);
  if (!m) return [];
  return [...m[1].matchAll(/"([a-z0-9.-]+)"/g)].map((x) => x[1]);
}

function clientActions(): ActionMap {
  const map: ActionMap = new Map();
  const adminDir = new URL("../src/admin/", import.meta.url);
  const files = readdirSync(adminDir).filter((f) => f.endsWith(".tsx"));
  for (const f of files) {
    const text = read(`plugins/community/src/admin/${f}`);
    // Direct: call("route", { action: ... }) / call<T>("route", {...})
    for (const m of text.matchAll(
      /call(?:<[^>]*>)?\(\s*"([a-z-]+)"\s*,\s*\{([\s\S]{0,240}?)\}/g,
    ))
      for (const a of bodyActions(m[2])) add(map, m[1], a);
    // act({ action: ... }) wrapper: route from its call("route")
    const actRoute = text.match(
      /const act = async[\s\S]{0,400}?call(?:<[^>]*>)?\(\s*"([a-z-]+)"/,
    )?.[1];
    if (actRoute)
      for (const m of text.matchAll(/\bact\(\s*\{([\s\S]{0,160}?)\}/g))
        for (const a of bodyActions(m[1])) add(map, actRoute, a);
    // OverviewTab dynamic moderate(action) / bulkModerate(action):
    // callers pass literals, including the keyboard ternary.
    for (const m of text.matchAll(/\b(?:bulkModerate|moderate)\(([^)]*)\)/g)) {
      // Keyboard ternary compares e.key === "a" first; that literal
      // is a key, not an action.
      const arg = m[1].split(",")[0].replace(/===\s*"[^"]*"/g, "");
      for (const a of arg.matchAll(/"([a-z-]+)"/g)) add(map, "moderate", a[1]);
    }
  }
  // PaymentDesk (payment-owned route): direct call, deskCall("x"),
  // and act("x", order) order actions.
  const desk = read("plugins/payment/src/PaymentDesk.tsx");
  for (const m of desk.matchAll(
    /call(?:<[^>]*>)?\(\s*"(payment-desk)"\s*,\s*\{([\s\S]{0,240}?)\}/g,
  ))
    for (const a of bodyActions(m[2])) add(map, m[1], a);
  for (const m of desk.matchAll(/\bdeskCall\("([a-z-]+)"\)/g))
    add(map, "payment-desk", m[1]);
  for (const m of desk.matchAll(/\bact\("([a-z-]+)",/g))
    add(map, "payment-desk", m[1]);
  // Member-facing manage callers outside the admin tabs.
  const calendar = read("src/pages/community/[slug]/calendar.astro");
  for (const m of calendar.matchAll(/callEvents\(\{([\s\S]{0,200}?)\}/g))
    for (const a of bodyActions(m[1])) add(map, "events", a);
  const membersPage = read("src/pages/community/[slug]/members.astro");
  for (const m of membersPage.matchAll(
    /memberJson\("\/api\/community\/manage\/([a-z-]+)"[\s\S]{0,240}?action:\s*"([a-z-]+)"/g,
  ))
    add(map, m[1], m[2]);
  return map;
}

function handlerActions(): ActionMap {
  const map: ActionMap = new Map();
  const constants = read("plugins/community/src/constants.ts");
  const routeOf = new Map<string, string>();
  for (const m of constants.matchAll(/export const (\w+_ROUTE) = "([a-z-]+)"/g))
    routeOf.set(m[1], m[2]);
  const dispatch = read("plugins/community/src/manage-routes.ts");
  const cases = [...dispatch.matchAll(/case (?:(\w+_ROUTE)|"([a-z-]+)"):/g)];
  cases.forEach((c, i) => {
    const route = c[2] ?? routeOf.get(c[1]);
    if (!route) return;
    const segment = dispatch.slice(c.index, cases[i + 1]?.index);
    for (const m of segment.matchAll(
      /(?<![A-Za-z_])(?:i\.action|body\.action|action|overviewAction)\s*(?:===|!==)\s*"([a-z0-9.-]+)"/g,
    ))
      if (m[1]) add(map, route, m[1]);
    // Overview allowlist array literal.
    for (const m of segment.matchAll(/\[([^\]]*)\]\.includes\(overviewAction\)/g))
      for (const a of m[1].matchAll(/"([a-z-]+)"/g)) add(map, route, a[1]);
  });
  // Payment-desk handler lives in the adapter (payment's door).
  const adapter = read("plugins/community/src/payment-adapter.ts");
  const desk = adapter.slice(adapter.indexOf("handlePaymentDesk"));
  for (const m of desk.matchAll(/action === "([a-z-]+)"/g))
    add(map, "payment-desk", m[1]);
  for (const m of desk.matchAll(/\[([^\]]*)\]\s*\n?\s*\.includes\(action\)/g))
    for (const a of m[1].matchAll(/"([a-z-]+)"/g)) add(map, "payment-desk", a[1]);
  return map;
}

/** Moderate actions handled by the named f.moderate fallthrough,
 *  not by a literal branch (contract 2026-12-25). */
const MODERATE_FALLTHROUGH = [
  "approve", "hide", "pin", "unpin", "trust", "dismiss", "restore",
];

describe("manage action registry: one owner", () => {
  test("registry covers every route except payment-desk; no route without schema", () => {
    expect(Object.keys(MANAGE_ACTIONS).sort()).toEqual(
      MANAGE_ROUTES.filter((r) => r !== "payment-desk").sort(),
    );
    for (const route of MANAGE_ROUTES) {
      const def = (MANAGE_ROUTE_REGISTRY as Record<string, any>)[route];
      if (route === "payment-desk") {
        // Payment owns and validates its desk actions; community
        // must not copy the list into a second schema.
        expect(def.input, route).toBeUndefined();
      } else {
        expect(def.input, route).toBeDefined();
      }
    }
  });

  test("every client action literal is registered (the set-role/get class)", () => {
    const client = clientActions();
    // Regression names: these three died live before the registry.
    expect(client.get("members")?.has("set-role")).toBe(true);
    expect(client.get("events")?.has("get")).toBe(true);
    expect(client.get("quests")?.has("get")).toBe(true);
    for (const [route, actions] of client) {
      if (route === "payment-desk") continue;
      const registered = MANAGE_ACTIONS[route as keyof typeof MANAGE_ACTIONS];
      expect(registered, `client route ${route}`).toBeDefined();
      for (const action of actions)
        expect((registered as readonly string[]).includes(action),
          `${route} client action ${action}`).toBe(true);
    }
  });

  test("every handler action literal is registered; every registered action has a handler", () => {
    const handler = handlerActions();
    for (const [route, actions] of Object.entries(MANAGE_ACTIONS)) {
      const handled = new Set(handler.get(route) ?? []);
      if (route === "moderate")
        for (const a of MODERATE_FALLTHROUGH) handled.add(a);
      for (const action of handled)
        expect((actions as readonly string[]).includes(action),
          `${route} handler action ${action}`).toBe(true);
      for (const action of actions)
        expect(handled.has(action),
          `${route} registered action ${action} has no handler`).toBe(true);
    }
  });

  test("payment-desk parity: client and adapter order actions equal PaymentDeskAction", () => {
    const pub = read("plugins/payment/src/public.ts");
    const union = pub.match(/export type PaymentDeskAction =([^;]+);/)?.[1] ?? "";
    const orderActions = [...union.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(orderActions.length).toBeGreaterThan(0);
    const client = clientActions().get("payment-desk") ?? new Set();
    const handler = handlerActions().get("payment-desk") ?? new Set();
    for (const action of orderActions) {
      expect(client.has(action), `client sends ${action}`).toBe(true);
      expect(handler.has(action), `adapter handles ${action}`).toBe(true);
    }
    for (const action of client)
      expect(handler.has(action),
        `payment-desk client action ${action} handled`).toBe(true);
  });

  test("schemas derive from the registry: orphans pass, dead/admin rejected", () => {
    expect(membersInputSchema.parse(
      { action: "set-role", user_id: "u1", role: "editor" }).role).toBe("editor");
    for (const role of MEMBERSHIP_ROLES)
      expect(membersInputSchema.parse({ action: "set-role", role }).role)
        .toBe(role);
    expect(() => membersInputSchema.parse(
      { action: "set-role", role: "admin" })).toThrow();
    expect(() => membersInputSchema.parse(
      { action: "set-role", role: "owner" })).toThrow();
    expect(eventInputSchema.parse({ action: "get", id: "e1" }).action)
      .toBe("get");
    expect(questInputSchema.parse({ action: "get", id: "q1" }).action)
      .toBe("get");
    // Dead enum: classroom list has no handler/client, schema refuses.
    expect(() => classroomInputSchema.parse({ action: "list" })).toThrow();
    expect(classroomInputSchema.parse({ action: "list-admin" }).action)
      .toBe("list-admin");
    // No passthrough double standard left.
    expect(summaryInputSchema.parse({})).toEqual({});
    expect(() => summaryInputSchema.parse({ action: "bogus" })).toThrow();
    expect(overviewInputSchema.parse({})).toEqual({});
    expect(() => overviewInputSchema.parse({ action: "bogus" })).toThrow();
    expect(analyticsInputSchema.parse({ action: "view" }).action).toBe("view");
    expect(() => analyticsInputSchema.parse({ action: "bogus" })).toThrow();
    expect(moderationQueueInputSchema.parse({ page: 2 }).page).toBe(2);
    expect(() => moderationQueueInputSchema.parse({ action: "bogus" }))
      .toThrow();
    // Every registered action parses through its route schema.
    const schemas: Record<string, { parse: (v: unknown) => any }> = {
      overview: overviewInputSchema,
      moderation: moderationQueueInputSchema,
      moderate: moderationInputSchema,
      categories: categoryInputSchema,
      tiers: tierInputSchema,
      invites: inviteInputSchema,
      classroom: classroomInputSchema,
      members: membersInputSchema,
      events: eventInputSchema,
      quests: questInputSchema,
      resources: resourceInputSchema,
      analytics: analyticsInputSchema,
    };
    for (const [route, actions] of Object.entries(MANAGE_ACTIONS)) {
      const schema = schemas[route];
      if (!schema) continue; // summary/update take no action field
      for (const action of actions)
        expect(schema.parse({ action }).action, `${route} ${action}`)
          .toBe(action);
    }
  });
});
