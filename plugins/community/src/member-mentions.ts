// Member @mentions (editor refine R3, ED-17..ED-21): safe member
// search for the suggestion menu, server-side id validation against
// active memberships, and mention notifications. Server-only module:
// the client editor (wysiwyg.ts) talks to it through the member API
// route (src/pages/api/community/feed.ts action "member-search") —
// plugin routes are staff-RBAC, so members never use those.
import { COMMUNITY_ID, COMMUNITY_PATH } from "./constants";
import {
  bodyExcerpt,
  portableToPlain,
  type PortableBlock,
  type PortableInline,
  type PortableText,
} from "./portable";
import { levelForPoints } from "./rules";
import { assertActiveMember, chunkBinds, getDb, getLevelConfig } from "./store";
import { emailForUser, notifyEvent } from "./email";

export interface MemberSearchResult {
  id: string;
  name: string;
  avatar_url: string;
  level: number;
}

export const MEMBER_SEARCH_LIMIT = 8;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/**
 * Suggestion search: active members only, public fields only (id,
 * display name, avatar, level — never email/tier), prefix matches
 * first, then the most active members. The caller must be an active
 * member (staff bypass via assertActiveMember), so a visitor or a
 * signed-in non-member cannot enumerate the member list. Rate limiting
 * lives at the API route (search bucket, account + IP).
 */
export async function searchMembers(
  actor: { id: string; role?: number },
  rawQuery: string,
): Promise<MemberSearchResult[]> {
  await assertActiveMember(actor);
  const query = String(rawQuery ?? "").trim().slice(0, 50);
  const db = await getDb();
  const like = `%${escapeLike(query)}%`;
  const prefix = `${escapeLike(query)}%`;
  const [rows, levelConfig] = await Promise.all([db.prepare(
    `SELECT m.user_id AS id, p.display_name AS name,
            COALESCE(p.avatar_url, '') AS avatar_url,
            COALESCE(m.points_total, 0) AS points
       FROM community_memberships m
       JOIN community_profiles p ON p.user_id = m.user_id
      WHERE m.community_id = ? AND m.status = 'active'
        AND m.user_id <> ?
        AND TRIM(p.display_name) <> ''
        AND (? = '' OR LOWER(p.display_name) LIKE LOWER(?) ESCAPE '\\')
      ORDER BY (CASE WHEN ? <> '' AND LOWER(p.display_name) LIKE LOWER(?) ESCAPE '\\'
                     THEN 0 ELSE 1 END),
               points DESC, p.display_name ASC
      LIMIT ?`,
  ).bind(COMMUNITY_ID, actor.id, query, like, query, prefix, MEMBER_SEARCH_LIMIT)
    .all<{ id: string; name: string; avatar_url: string; points: number }>(), getLevelConfig()]);
  return (rows.results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    avatar_url: r.avatar_url,
    level: levelForPoints(r.points ?? 0, levelConfig),
  }));
}

/** Member mentions are kind "member" or kindless (older editor nodes);
 *  resource mentions (course/lesson/...) are a different world. */
const isMemberMention = (c: PortableInline): boolean =>
  c._type === "mention" && (!c.kind || c.kind === "member");

function inlineMentions(children: PortableInline[] | undefined) {
  return (children ?? []).filter(isMemberMention) as
    Extract<PortableInline, { _type: "mention" }>[];
}

/** Pure: every member-mention occurrence in a Portable Text doc. */
export function collectMemberMentions(
  pt: PortableText,
): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  for (const b of Array.isArray(pt) ? pt : []) {
    if (b._type === "block")
      for (const m of inlineMentions(b.children)) out.push({ id: m.id, label: m.label });
    else if (b._type === "table")
      for (const row of b.rows ?? [])
        for (const cell of row.cells ?? [])
          for (const m of inlineMentions(cell.children)) out.push({ id: m.id, label: m.label });
  }
  return out;
}

/**
 * Pure: resolve member mentions against the active-member map.
 * Valid id -> label refreshed to the current display name, kind pinned
 * to "member", href to the member's profile context. Unknown/inactive
 * id (forged via API, legacy @label text, member who left) -> plain
 * "@label" text, never a chip and never notified.
 */
export function resolveMentionsInPortable(
  pt: PortableText,
  active: ReadonlyMap<string, string>,
): { pt: PortableText; memberIds: string[]; mentionCount: number; changed: boolean } {
  const memberIds: string[] = [];
  let mentionCount = 0;
  let changed = false;
  const resolveInline = (children: PortableInline[]): PortableInline[] =>
    children.map((c) => {
      if (!isMemberMention(c) || c._type !== "mention") return c;
      const name = active.get(c.id);
      if (!name) {
        changed = true;
        return { _type: "span", _key: c._key, text: `@${c.label}`, marks: [] };
      }
      mentionCount++;
      if (!memberIds.includes(c.id)) memberIds.push(c.id);
      const href = `${COMMUNITY_PATH}/members#member-${c.id}`;
      if (c.label !== name || c.kind !== "member" || c.href !== href) changed = true;
      return { ...c, label: name, kind: "member" as const, href };
    });
  const out: PortableBlock[] = (Array.isArray(pt) ? pt : []).map((b) => {
    if (b._type === "block") return { ...b, children: resolveInline(b.children ?? []) };
    if (b._type === "table")
      return { ...b, rows: (b.rows ?? []).map((row) => ({
        ...row,
        cells: (row.cells ?? []).map((cell) => ({
          ...cell, children: resolveInline(cell.children ?? []),
        })),
      })) };
    return b;
  });
  return { pt: out, memberIds, mentionCount, changed };
}

async function activeMemberNames(ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const db = await getDb();
  for (const chunk of chunkBinds([...new Set(ids)])) {
    const rows = await db.prepare(
      `SELECT m.user_id AS id, COALESCE(p.display_name, '') AS name
         FROM community_memberships m
         LEFT JOIN community_profiles p ON p.user_id = m.user_id
        WHERE m.community_id = ? AND m.status = 'active'
          AND m.user_id IN (${chunk.map(() => "?").join(",")})`,
    ).bind(COMMUNITY_ID, ...chunk).all<{ id: string; name: string }>();
    for (const r of rows.results ?? [])
      if (r.name.trim()) names.set(r.id, r.name);
  }
  return names;
}

export interface ResolvedRichBody {
  body: string;
  body_pt: string;
  memberIds: string[];
  mentionCount: number;
  /** Live labels for render callers (id -> name, null = departed). */
  mentionNames: Record<string, string | null>;
}

/**
 * Validate the member mentions inside a normalized rich body. Content
 * without member mentions passes through untouched (legacy plain body
 * is never rewritten); when a mention is relabeled or downgraded the
 * plain projection is regenerated so body and body_pt stay in sync.
 */
export async function resolveMemberMentions(
  rich: { body: string; body_pt: string },
): Promise<ResolvedRichBody> {
  let pt: PortableText;
  try { pt = JSON.parse(rich.body_pt) as PortableText; }
  catch { return { ...rich, memberIds: [], mentionCount: 0, mentionNames: {} }; }
  const mentions = collectMemberMentions(pt);
  if (!mentions.length) return { ...rich, memberIds: [], mentionCount: 0, mentionNames: {} };
  const active = await activeMemberNames(mentions.map((m) => m.id));
  const mentionNames = Object.fromEntries(
    [...new Set(mentions.map((m) => m.id))].map((id) => [id, active.get(id) ?? null]));
  const resolved = resolveMentionsInPortable(pt, active);
  if (!resolved.changed)
    return { ...rich, memberIds: resolved.memberIds, mentionCount: resolved.mentionCount, mentionNames };
  return {
    body: portableToPlain(resolved.pt),
    body_pt: JSON.stringify(resolved.pt),
    memberIds: resolved.memberIds,
    mentionCount: resolved.mentionCount,
    mentionNames,
  };
}

/**
 * Live mention labels for render (ED-20): id -> current display name,
 * or null when the member is no longer active (render as plain text).
 * Render surfaces pass this map to renderPortableHtml; wiring it into
 * every surface is the R1 render stage, the resolver lives here.
 */
export async function mentionNameMap(
  pt: PortableText,
): Promise<Map<string, string | null>> {
  const ids = [...new Set(collectMemberMentions(pt).map((m) => m.id))];
  const active = await activeMemberNames(ids);
  return new Map(ids.map((id) => [id, active.get(id) ?? null]));
}

/** Same live labels as a JSON record for API payloads (Manage queue,
 *  reviews, quest submissions): one query for many rows' PT, so admin
 *  render callers pass mentionNames exactly like RichBody does
 *  instead of showing the stored (possibly stale) label. */
export async function mentionNamesRecord(
  ptJsons: (string | null | undefined)[],
): Promise<Record<string, string | null>> {
  const ids = new Set<string>();
  for (const json of ptJsons) {
    if (!json) continue;
    try {
      for (const m of collectMemberMentions(JSON.parse(json) as PortableText)) ids.add(m.id);
    } catch { /* legacy row: no PT, no chips */ }
  }
  if (!ids.size) return {};
  const active = await activeMemberNames([...ids]);
  return Object.fromEntries([...ids].map((id) => [id, active.get(id) ?? null]));
}

/**
 * Notify mentioned members once per piece of content (ED-19): bell +
 * summary-lane email through the one notifyEvent door. The stable
 * dedupeKey (mention:<contentKey>:<user>) makes approving held
 * content or editing a replay no-op — no href scan. Best-effort:
 * never breaks the write.
 */
export async function notifyMentions(opts: {
  actorId: string;
  memberIds: string[];
  kind: "post" | "comment";
  href: string;
  contentKey: string;
  /** Post title the mention sits in/on, when the caller has it. */
  title?: string;
  /** Plain body of the mentioning post/comment, for an excerpt. */
  excerpt?: string;
}): Promise<void> {
  const targets = [...new Set(opts.memberIds)].filter((id) => id && id !== opts.actorId);
  if (!targets.length) return;
  try {
    const db = await getDb();
    const actor = await db.prepare(
      "SELECT display_name FROM community_profiles WHERE user_id = ?",
    ).bind(opts.actorId).first<{ display_name: string }>().catch(() => null);
    const actorName = actor?.display_name?.trim() || "A member";
    const title = (opts.title ?? "").replace(/https?:\/\/\S+/g, "").trim();
    const where = title
      ? `in "${title}"`
      : opts.kind === "post" ? "in a post" : "in a comment";
    const excerpt = opts.excerpt
      ? bodyExcerpt(opts.excerpt, null, 180).replace(/https?:\/\/\S+/g, "[link]")
      : "";
    // Bell text is a fragment carrying title + excerpt: the bell
    // UI renders actor_name before it and the daily summary
    // prefixes the actor name, so the name must not lead the text
    // (it would show twice). Subject/body name the actor in full.
    const text = `mentioned you ${where}${excerpt ? `: "${excerpt}"` : ""}`;
    for (const id of targets)
      await notifyEvent({
        kind: "mention", actorId: opts.actorId,
        recipients: [{ user_id: id, email: await emailForUser(id).catch(() => "") }],
        text, href: opts.href,
        email: {
          subject: `${actorName} mentioned you ${where}`,
          body: `${actorName} mentioned you ${where}.${excerpt ? `\n\n"${excerpt}"` : ""}`,
          ctaLabel: "Read it", ctaPath: opts.href,
        },
        emailKind: "mention",
        dedupeKey: `mention:${opts.contentKey}:${id}`,
      });
  } catch { /* best effort */ }
}
