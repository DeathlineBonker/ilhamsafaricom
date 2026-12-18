// Kontrak E slice 1: the ONE community-page entry ritual. Every
// src/pages/community/[slug] page opens through communityPageContext:
// slug/community lookup, viewerUser, memberSnapshot (C), viewerBundleFor
// (B), gateContext once, canReadInside/canReadPublic decision, and the
// redirect decision returned as data (the page does
// `if (ctx.redirect) return Astro.redirect(ctx.redirect)`).
//
// Variants are explicit options, never a rival ritual:
// - access: "public" (privateGate flag, no redirect: feed/about),
//   "public-redirect" (search), "inside" (tabs redirect to /about),
//   "none" (chrome-less / domain doors: join, sign-in, confirm,
//   notifications, unsubscribe, manage, checkout, profile).
// - snapshot: false for doors that must not auto-join/sync on arrival
//   (join/sign-in run their own membership domain actions; confirm/
//   notifications/unsubscribe never snapshotted), { readOnly: true }
//   for the feed post-partial fragment.
// - bundle/gate: false only for layout-less doors (join/sign-in);
//   every layout page gets bundle + gateCtx here so CommunityLayout
//   never computes its own fallback. gate { overrides: true } only
//   where the page consumes per-resource overrides; the layout's old
//   fallback was overrides:false, which stays the default.
//   gate "partial" = the feed fragment's synthetic standard context
//   (no bundle/gate queries for one post open).
// - slug: "strict" (wrong slug = not-found page) vs "fallback"
//   (slug ?? COMMUNITY_SLUG + plain 404: confirm/notifications/
//   unsubscribe email-link surfaces). Preserved exactly per page.
// - requireUser: anon redirect target (string or from community),
//   decided before snapshot/bundle, as the pages did.
// - guard / afterSnapshot: the two genuine domain seams — manage's
//   staff check must run before snapshot side effects, the feed's
//   pending-invite redirect after snapshot but before bundle. Each
//   returns a redirect target or null; everything else is ritual.
//
// Import direction: this file imports src/lib/identity (snapshot/
// bundle owner). No cycle: identity imports plugin identity/
// capability/store, never page-context. Precedent: ratelimit.ts
// already re-exports src/lib/ratelimit from this folder.
import {
  memberSnapshot,
  viewerBundleFor,
  viewerUser,
  type MemberSnapshot,
  type ViewerUser,
} from "../../../src/lib/identity";
import { COMMUNITY_PATH, COMMUNITY_SLUG } from "./constants";
import { communityNotFound, communityUnavailable } from "./notfound";
import {
  canReadInside,
  canReadPublic,
  type Community,
} from "./rules";
import { cacheControlFor } from "./seo";
import {
  communityCachePart,
  getCommunityBySlug,
  makeDefer,
  viewerBundle,
  type ViewerBundle,
} from "./store";
import { sharedCached } from "./shared-cache";
import { gateContext, type GateContext } from "./tiers";

export type PageAccess = "public" | "public-redirect" | "inside" | "none";

export interface PageContextOptions {
  access?: PageAccess;
  snapshot?: boolean | { readOnly?: boolean };
  bundle?: boolean;
  gate?: boolean | { overrides?: boolean } | "partial";
  slug?: "strict" | "fallback";
  /** Cache-Control: "public" = cacheControlFor(visibility, signed-in),
   *  "private" = private, no-store. Needs `headers`. */
  cache?: "public" | "private";
  headers?: Headers;
  requireUser?: string | ((community: Community) => string);
  /** Redirect decided after the strict slug check but before the
   *  community lookup (checkout's legacy ?order= -> /pay hop). */
  earlyRedirect?: string | null;
  guard?: (pre: {
    community: Community;
    user: ViewerUser;
  }) => Promise<string | null> | string | null;
  afterSnapshot?: (pre: {
    community: Community;
    user: ViewerUser | null;
    snapshot: MemberSnapshot | null;
    memberStatus: string | null;
    isActiveMember: boolean;
  }) => Promise<string | null> | string | null;
}

interface PageContextBase {
  user: ViewerUser | null;
  snapshot: MemberSnapshot | null;
  memberStatus: string | null;
  isActiveMember: boolean;
  isOwner: boolean;
  bundle: ViewerBundle | null;
  gateCtx: GateContext;
  /** !canReadPublic — feed/about render the private gate in place. */
  privateGate: boolean;
  canReadInside: boolean;
  canReadPublic: boolean;
}

export type CommunityPageContext =
  | (PageContextBase & {
      response: null;
      redirect: string | null;
      community: Community;
    })
  | (PageContextBase & {
      response: Response;
      redirect: null;
      community: null;
    });

const emptyGate = (activeMember = false): GateContext => ({
  activeMember,
  tier: "standard",
  tier_expires_at: null,
  points: 0,
  level: 1,
  overrides: new Set<string>(),
  read_only: false,
  pending_tier: null,
  pending_starts_at: null,
});

export async function communityPageContext(
  locals: Parameters<typeof viewerUser>[0],
  slugParam: string | undefined,
  opts: PageContextOptions = {},
): Promise<CommunityPageContext> {
  const base: PageContextBase = {
    user: null,
    snapshot: null,
    memberStatus: null,
    isActiveMember: false,
    isOwner: false,
    bundle: null,
    gateCtx: emptyGate(),
    privateGate: false,
    canReadInside: false,
    canReadPublic: false,
  };
  const fail = (response: Response): CommunityPageContext => ({
    ...base,
    response,
    redirect: null,
    community: null,
  });

  if (opts.slug !== "fallback" && slugParam !== COMMUNITY_SLUG)
    return fail(communityNotFound());
  if (opts.earlyRedirect)
    // Community not loaded yet; the page returns the redirect
    // before touching community (same contract as every redirect).
    return { ...base, response: null, redirect: opts.earlyRedirect,
      community: null as unknown as Community };
  // LT-17: the community row is identical for every viewer and
  // was one serial D1 round-trip at the head of every tab render.
  // Shared-cache it 60s on the render path only (in-isolate memo
  // in front of KV); every store door that writes the row purges
  // the part, and write/API paths still read it fresh. A missing
  // row is never cached (setup must land the moment it exists),
  // so the loader throws a sentinel instead of returning null.
  const slug = slugParam ?? COMMUNITY_SLUG;
  let community: Community | null;
  try {
    community = await sharedCached(
      communityCachePart(slug),
      async () => {
        const row = await getCommunityBySlug(slug);
        if (!row) throw new Error("community-missing");
        return row;
      },
      undefined,
      { ttlSeconds: 60, waitUntil: makeDefer(locals) },
    );
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "community-missing")
      throw err;
    community = null;
  }
  if (!community)
    return fail(
      opts.slug === "fallback"
        ? new Response("Not found", { status: 404 })
        : communityUnavailable(),
    );

  const user = viewerUser(locals);
  if (opts.cache === "private")
    opts.headers?.set("Cache-Control", "private, no-store");
  else if (opts.cache === "public")
    opts.headers?.set(
      "Cache-Control",
      cacheControlFor(community.visibility, !!user),
    );

  const done = (
    redirect: string | null,
    extra: Partial<PageContextBase> = {},
  ): CommunityPageContext => ({
    ...base,
    user,
    isOwner: !!user && community.owner_user_id === user.id,
    ...extra,
    response: null,
    redirect,
    community,
  });

  if (!user && opts.requireUser)
    return done(
      typeof opts.requireUser === "function"
        ? opts.requireUser(community)
        : opts.requireUser,
    );
  if (user && opts.guard) {
    const redirect = await opts.guard({ community, user });
    if (redirect) return done(redirect);
  }

  // LT-17: bundle is a read-only membership projection; start it
  // alongside the snapshot instead of after it (one serial D1
  // round-trip saved per member render). It is only consumed
  // after the access/afterSnapshot decisions below, and validated
  // against the snapshot: auto-join/owner-claim inside the
  // snapshot changes status/is_owner, which a pre-snapshot bundle
  // cannot see — on mismatch it is refetched fresh (bypassing the
  // request memo, which holds the speculative result).
  const bundlePromise =
    opts.bundle === false || !user ? null : viewerBundleFor(locals);
  const snapshot =
    opts.snapshot === false
      ? null
      : await memberSnapshot(
          locals,
          community,
          typeof opts.snapshot === "object" ? opts.snapshot : {},
        );
  const memberStatus = snapshot?.status ?? null;
  const isActiveMember = snapshot?.isActiveMember ?? false;
  const isOwner =
    snapshot?.isOwner ?? (!!user && community.owner_user_id === user.id);
  const readPublic = canReadPublic(community, user, memberStatus);
  const readInside = canReadInside(community, user, memberStatus);
  const access = opts.access ?? "none";
  const decided: Partial<PageContextBase> = {
    snapshot,
    memberStatus,
    isActiveMember,
    isOwner,
    privateGate: !readPublic,
    canReadInside: readInside,
    canReadPublic: readPublic,
  };
  if (
    (access === "inside" && !readInside) ||
    (access === "public-redirect" && !readPublic)
  )
    return done(`${COMMUNITY_PATH}/about`, decided);

  if (opts.afterSnapshot) {
    const redirect = await opts.afterSnapshot({
      community,
      user,
      snapshot,
      memberStatus,
      isActiveMember,
    });
    if (redirect) return done(redirect, decided);
  }

  let bundle = bundlePromise ? await bundlePromise : null;
  if (
    bundle && user && snapshot &&
    (bundle.status !== memberStatus || (bundle.is_owner === 1) !== isOwner)
  )
    bundle = await viewerBundle(user.id).catch(() => bundle);
  const gateCtx =
    opts.gate === false
      ? emptyGate()
      : opts.gate === "partial"
        ? emptyGate(isActiveMember)
        : await gateContext(user?.id ?? null, {
            overrides:
              typeof opts.gate === "object" ? opts.gate.overrides : false,
            bundle,
          });
  return done(null, { ...decided, bundle, gateCtx });
}
