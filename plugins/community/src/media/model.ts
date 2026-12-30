// One media model for every surface (media redesign R1). Legacy
// image/youtube blocks are read forever as media; new writes are media.
/** Visibility predicate, defined here (the lowest media module) so
 *  rules.ts can read the provider contract table in media/registry
 *  without an import cycle (registry -> model -> rules -> registry
 *  would read the table before it exists). rules.ts re-exports this
 *  as its public door; there is exactly one definition. */
export const isPrivateCommunity = (
  community: { visibility: string } | string | null | undefined,
): boolean =>
  (typeof community === "string" ? community : community?.visibility) === "private";
export type MediaKind = "image" | "video" | "audio" | "file" | "embed" | "link";
export type EmbedProvider = "youtube" | "vimeo" | "loom" | "slides" | "canva" | "allplay";
export interface MediaBlock {
  _type: "media"; _key: string; kind: MediaKind;
  src?: string; provider?: EmbedProvider; providerId?: string;
  width?: number; height?: number; alt?: string; caption?: string;
  poster?: string; name?: string; size?: number; mime?: string; duration?: number;
}
export const MEDIA_KINDS: MediaKind[] = ["image","video","audio","file","embed","link"];
/** Per-kind block caps by profile (generalizes maxImages/maxYoutube). */
export const MEDIA_LIMITS: Record<string, Record<MediaKind, number>> = {
  member: { image: 10, video: 3, audio: 3, file: 3, embed: 3, link: 3 },
  admin: { image: 20, video: 5, audio: 5, file: 5, embed: 5, link: 5 },
  lesson: { image: 50, video: 20, audio: 20, file: 20, embed: 20, link: 20 },
};
export function legacyToMedia(b: any): MediaBlock | null {
  if (!b || typeof b !== "object") return null;
  if (b._type === "media" && MEDIA_KINDS.includes(b.kind)) return b as MediaBlock;
  if (b._type === "image" && typeof b.src === "string")
    return { _type: "media", _key: b._key ?? "", kind: "image", src: b.src, ...(b.alt ? { alt: b.alt } : {}) };
  if (b._type === "youtube" && typeof b.videoId === "string")
    return { _type: "media", _key: b._key ?? "", kind: "embed", provider: "youtube", providerId: b.videoId };
  return null;
}
/** Kinds that can enter through the one upload door (R3). */
export type UploadKind = "image" | "video" | "audio" | "file";
/** Upload door response: enough to insert a whole media block (R4). */
export interface UploadedMedia {
  url: string; kind: UploadKind; mime: string; size: number; name: string;
  width?: number; height?: number; duration?: number;
}

/** ── Per-object media access (media contract 2026-12-22) ──────────
 * Three classes, decided by what REFERENCES the file, not its folder:
 *  - brand:  community logo/cover — always public, even when the
 *            community is private (sign-in page, email, OG scrapers
 *            have no session).
 *  - member: ordinary published post/comment/review/avatar media and
 *            course/event COVERS (teaser surfaces) — public in a
 *            public community, active-member/staff in a private one.
 *  - gated:  referenced by tier/level-gated lesson/post/quest
 *            content or a gated course/event DESCRIPTION — served
 *            only to a viewer who passes that content's own gate,
 *            404 otherwise.
 *  - unreferenced: nothing published references the file yet (fresh
 *            upload being composed, orphan, media whose only
 *            references are draft/deleted). Batch L (2026-12-23):
 *            never public — uploader/staff only, no-store cache,
 *            until a legitimate published reference exists. Before
 *            this, an unreferenced file in a public community was
 *            visitor-public with a 1-year immutable cache, so draft,
 *            deleted, or later-gated media stayed open forever.
 * A file referenced from several places is as public as its most
 * permissive legitimate reference: the same image in a free post and
 * a Premium lesson is already public via the post, so any context
 * the viewer passes allows the serve; only when NO referencing
 * context passes is it denied. Unpublished content (draft course/
 * quest/event, pending/deleted post) never widens access — it counts
 * for staff (and the author) only, so a draft Premium lesson's media
 * cannot leak through the member fallback. Quest submissions are
 * author/staff only, matching who can read them.
 * Imports are dynamic: model.ts is read by portable/wysiwyg, and a
 * static store/tiers import would cycle (store -> portable -> model)
 * and drag server code toward the client bundle. */
export type MediaAccessClass = "brand" | "member" | "gated" | "unreferenced";
export interface MediaViewer { id: string; role: number }
export interface MediaCommunityRef {
  id: string; visibility: string;
  logo_url?: string | null; cover_url?: string | null;
}
export interface MediaAccessDecision {
  accessClass: MediaAccessClass;
  allowed: boolean;
  /** True only when a visitor could legitimately see the file, so a
   *  shared cache may keep it. Anything member/gated/private is
   *  private-cached even when this viewer is allowed. */
  cachePublic: boolean;
  /** True when no published reference legitimately grants this
   *  serve (unreferenced, draft/deleted-only, quest submission):
   *  the response must be private, no-store so no cache — shared
   *  or browser — can keep the bytes alive past the reference
   *  state that allowed them. */
  noStore: boolean;
}

interface GateFieldsLike {
  gate_tier?: string | null; gate_level?: number | null;
  gate_mode?: string | null;
}
interface RefContext {
  kind: string; ref_id: string; course_id: string | null;
  author_id: string | null; published: number;
  // Gate chain slots, normalized per kind in SQL below:
  // lesson = [course, module, lesson], course/quest/event = [self],
  // post/comment = post gate in slot 1 + category gate in cat_*.
  g1_tier: string | null; g1_level: number | null; g1_mode: string | null;
  g2_tier: string | null; g2_level: number | null; g2_mode: string | null;
  g3_tier: string | null; g3_level: number | null; g3_mode: string | null;
  cat_tier: string | null; cat_level: number | null;
}

/** Every row that can reference an uploaded file, with its gate.
 *  The key is a server UUID, so the instr() substring scan is
 *  exact-object. (LIKE with a full UUID pattern is rejected by D1
 *  as "pattern too complex" — proven live 2026-12-23; that, plus
 *  the compound-SELECT branch limit below, made every non-brand
 *  media serve 404 fail-closed since the media contract landed.)
 *  Adding a rich-content column
 *  without adding a branch here reopens the gated-media leak —
 *  same rule as ORPHAN_REFERENCE_QUERIES.
 *
 *  D1 also rejects compound SELECTs beyond a small branch count
 *  ("too many terms in compound SELECT"; the old single 9-branch
 *  UNION failed on D1). Branches therefore run in chunks of four
 *  UNIONs per query; results are concatenated. */
const REFERENCE_BRANCHES: { likes: number; sql: string }[] = [
  { likes: 3, sql: `SELECT 'lesson' AS kind, l.id AS ref_id, l.course_id AS course_id,
  NULL AS author_id, (c.status = 'published') AS published,
  c.gate_tier AS g1_tier, c.gate_level AS g1_level, c.gate_mode AS g1_mode,
  m.gate_tier AS g2_tier, m.gate_level AS g2_level, m.gate_mode AS g2_mode,
  l.gate_tier AS g3_tier, l.gate_level AS g3_level, l.gate_mode AS g3_mode,
  NULL AS cat_tier, NULL AS cat_level
FROM community_lessons l
JOIN community_courses c ON c.id = l.course_id
LEFT JOIN community_modules m ON m.id = l.module_id
WHERE l.community_id = ? AND (instr(l.body, ?) > 0 OR instr(l.body_pt, ?) > 0
  OR instr(l.video_url, ?) > 0)` },
  { likes: 1, sql: `SELECT 'course-cover', c.id, c.id, NULL, (c.status = 'published'),
  c.gate_tier, c.gate_level, c.gate_mode,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_courses c
WHERE c.community_id = ? AND instr(c.cover_url, ?) > 0` },
  { likes: 2, sql: `SELECT 'course', c.id, c.id, NULL, (c.status = 'published'),
  c.gate_tier, c.gate_level, c.gate_mode,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_courses c
WHERE c.community_id = ? AND (instr(c.description, ?) > 0
  OR instr(c.description_pt, ?) > 0)` },
  { likes: 3, sql: `SELECT 'post', p.id, NULL, p.author_id,
  (p.status = 'published' AND p.deleted_at IS NULL),
  p.gate_tier, p.gate_level, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, cat.gate_tier, cat.gate_level
FROM community_posts p
LEFT JOIN community_categories cat ON cat.id = p.category_id
WHERE p.community_id = ? AND (instr(p.image_url, ?) > 0
  OR instr(p.body, ?) > 0 OR instr(p.body_pt, ?) > 0)` },
  { likes: 2, sql: `SELECT 'comment', cm.id, NULL, cm.author_id,
  (cm.status = 'published' AND cm.deleted_at IS NULL
    AND p.status = 'published' AND p.deleted_at IS NULL),
  p.gate_tier, p.gate_level, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, cat.gate_tier, cat.gate_level
FROM community_comments cm
JOIN community_posts p ON p.id = cm.post_id
LEFT JOIN community_categories cat ON cat.id = p.category_id
WHERE cm.community_id = ? AND (instr(cm.body, ?) > 0 OR instr(cm.body_pt, ?) > 0)` },
  { likes: 2, sql: `SELECT 'quest', q.id, NULL, NULL, (q.status = 'published'),
  q.gate_tier, q.gate_level, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_quests q
WHERE q.community_id = ? AND (instr(q.description, ?) > 0
  OR instr(q.description_pt, ?) > 0)` },
  { likes: 1, sql: `SELECT 'event-cover', e.id, NULL, NULL, (e.status = 'published'),
  e.gate_tier, e.gate_level, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_events e
WHERE e.community_id = ? AND instr(e.cover_url, ?) > 0` },
  { likes: 2, sql: `SELECT 'event', e.id, NULL, NULL, (e.status = 'published'),
  e.gate_tier, e.gate_level, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_events e
WHERE e.community_id = ? AND (instr(e.description, ?) > 0
  OR instr(e.description_pt, ?) > 0)` },
  { likes: 2, sql: `SELECT 'submission', s.id, NULL, s.user_id, 0,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_quest_submissions s
WHERE s.community_id = ? AND (instr(s.body, ?) > 0 OR instr(s.body_pt, ?) > 0)` },
  { likes: 2, sql: `SELECT 'review', r.id, NULL, r.user_id, (r.status = 'visible'),
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_reviews r
WHERE r.community_id = ? AND (instr(r.body, ?) > 0 OR instr(r.body_pt, ?) > 0)` },
  { likes: 4, sql: `SELECT 'community', com.id, NULL, NULL, 1,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community com
WHERE com.id = ? AND (instr(com.description, ?) > 0
  OR instr(com.description_pt, ?) > 0 OR instr(com.rules_pt, ?) > 0
  OR instr(com.welcome_message, ?) > 0)` },
  { likes: 1, sql: `SELECT 'profile', pr.user_id, NULL, pr.user_id, 1,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
FROM community_profiles pr
WHERE ? IS NOT NULL AND instr(pr.avatar_url, ?) > 0` },
];
// The profile branch has no community_id column; its first bind is a
// dummy non-null community id so every branch binds the same shape
// (community_id + key substrings). Avatar was missing from this scan
// before Batch L and only served through the old
// unreferenced-public fallback.
const REFERENCE_CHUNK = 4;

/** The serve route injects the server doors (store/tiers/rules/
 *  capability); shapes are the real functions' contracts, narrowed
 *  to what the decision below consumes. */
export interface MediaAccessDeps {
  getDb: () => Promise<{
    prepare: (sql: string) => {
      bind: (...values: unknown[]) => {
        all: <T>() => Promise<{ results?: T[] }>;
      };
    };
  }>;
  gateContext: (userId: string | null) => Promise<{
    activeMember: boolean; tier: string; level: number;
    overrides: ReadonlySet<string>;
  }>;
  canRoleNumber: (role: number, capability: "gate.view") => boolean;
  effectiveGate: (chain: GateFieldsLike[]) => { tier: string; level: number };
  gateForResource: (row: { gate_tier?: string | null; gate_level?: number | null })
    => { tier: string; level: number };
  postGate: (post: {
    gate_tier?: string | null; gate_level?: number | null;
    category_gate_tier?: string | null; category_gate_level?: number | null;
  }) => { tier: string; level: number };
  resolveEffectiveGate: (
    gate: { tier: "free" | "member" | "standard" | "premium" | "vip"; level: number },
    actor: {
      loggedIn: boolean; activeMember: boolean; tier: string;
      level: number; staff: boolean; override: boolean;
    },
  ) => { allowed: boolean };
  gateTierRank: (tier: string | null | undefined) => number;
}

export async function mediaAccessForKey(
  key: string, community: MediaCommunityRef, viewer: MediaViewer | null,
  deps: MediaAccessDeps,
): Promise<MediaAccessDecision> {
  const privateCommunity = isPrivateCommunity(community);
  // Brand first, before any DB work: logo/cover stay public (and
  // keep working) even if the reference scan below would fail.
  const brand = [community.logo_url, community.cover_url]
    .some((u) => !!u && u.includes(key));
  if (brand) return { accessClass: "brand", allowed: true, cachePublic: true, noStore: false };

  const staff = !!viewer && deps.canRoleNumber(viewer.role, "gate.view");
  const ctx = await deps.gateContext(viewer?.id ?? null);
  const actor = {
    loggedIn: !!viewer, activeMember: ctx.activeMember,
    tier: ctx.tier, level: ctx.level, staff,
  };
  // Member-class answer for this viewer (private community overlay).
  const memberAllowed = !privateCommunity || staff || ctx.activeMember;

  const db = await deps.getDb();
  const pattern = key;
  const rows: RefContext[] = [];
  for (let i = 0; i < REFERENCE_BRANCHES.length; i += REFERENCE_CHUNK) {
    const chunk = REFERENCE_BRANCHES.slice(i, i + REFERENCE_CHUNK);
    const binds: string[] = [];
    for (const branch of chunk) {
      binds.push(community.id, ...Array(branch.likes).fill(pattern));
    }
    const part = (await db.prepare(
      chunk.map((b) => b.sql).join("\nUNION ALL\n"),
    ).bind(...binds).all<RefContext>()).results ?? [];
    rows.push(...part);
  }

  if (!rows.length) {
    // Nothing references it (yet): Batch L — never public. Only the
    // uploader (fresh upload being composed/previewed) or staff may
    // see it, and never through a cache. A legacy file with no
    // upload record is staff-only until referenced legitimately.
    let uploader = false;
    if (viewer && !staff) {
      const up = (await db.prepare(
        "SELECT user_id FROM community_uploads WHERE key = ?",
      ).bind(key).all<{ user_id: string }>()).results ?? [];
      uploader = up.some((r) => r.user_id === viewer.id);
    }
    return {
      accessClass: "unreferenced", allowed: staff || uploader,
      cachePublic: false, noStore: true,
    };
  }

  let sawGated = false;
  let allowed = false;
  let cachePublic = false;
  // A serve granted only by draft/deleted/submission references
  // must not be cached anywhere (Batch L).
  let publishedGrant = false;
  for (const row of rows) {
    const isAuthor = !!viewer && row.author_id === viewer.id;
    // Effective gate for gated kinds; null = plain member context.
    let gate: { tier: string; level: number } | null = null;
    if (row.kind === "lesson") {
      const chain: GateFieldsLike[] = [
        { gate_tier: row.g1_tier, gate_level: row.g1_level, gate_mode: row.g1_mode },
        { gate_tier: row.g2_tier, gate_level: row.g2_level, gate_mode: row.g2_mode },
        { gate_tier: row.g3_tier, gate_level: row.g3_level, gate_mode: row.g3_mode },
      ];
      gate = deps.effectiveGate(chain);
    } else if (row.kind === "quest" || row.kind === "course"
      || row.kind === "event") {
      // Description media follows the resource's own gate (Batch L:
      // a gated course/event description's images were member-public
      // before, even though the description text itself is redacted
      // for locked viewers). Covers are separate rows
      // (course-cover/event-cover) and stay teaser/member class.
      gate = deps.gateForResource(
        { gate_tier: row.g1_tier, gate_level: row.g1_level });
    } else if (row.kind === "post" || row.kind === "comment") {
      gate = deps.postGate({
        gate_tier: row.g1_tier, gate_level: row.g1_level,
        category_gate_tier: row.cat_tier, category_gate_level: row.cat_level,
      });
    }
    // A gate above visitor level (member/premium/vip or a level
    // floor) makes this a gated context; a free gate in a public
    // community is plain member-class-public. In a private
    // community even free content is member-only.
    const gatedContext = !!gate
      && (deps.gateTierRank(gate.tier) > 0 || gate.level > 0);
    if (gatedContext) sawGated = true;

    let contextAllowed: boolean;
    let contextPublic = false;
    if (row.kind === "submission") {
      contextAllowed = staff || isAuthor;
      sawGated = true; // private by nature, never shared-cached
    } else if (!row.published) {
      // Draft/pending/deleted content widens nothing.
      contextAllowed = staff || isAuthor;
    } else if (gate) {
      const override = ctx.overrides.has(`${row.kind}:${row.ref_id}`)
        || (!!row.course_id && ctx.overrides.has(`course:${row.course_id}`));
      contextAllowed = deps.resolveEffectiveGate(gate as { tier: "free" | "member" | "standard" | "premium" | "vip"; level: number },
        { ...actor, override }).allowed && memberAllowed;
      // Public = the gate owner opens it for a visitor.
      contextPublic = !privateCommunity
        && deps.resolveEffectiveGate(gate as { tier: "free" | "member" | "standard" | "premium" | "vip"; level: number },
          { loggedIn: false, activeMember: false, tier: "standard",
            level: 0, staff: false, override: false }).allowed;
    } else {
      // Review / community description / rules: member class.
      contextAllowed = memberAllowed;
      contextPublic = !privateCommunity;
    }
    if (contextAllowed) {
      allowed = true;
      if (contextPublic) cachePublic = true;
      if (row.published && row.kind !== "submission") publishedGrant = true;
    }
  }
  return {
    accessClass: sawGated ? "gated" : "member",
    allowed, cachePublic: allowed && cachePublic,
    noStore: allowed && !publishedGrant,
  };
}
