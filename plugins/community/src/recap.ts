// Plan email recap (Tahap 1): a Medium-style digest of community
// writing, sectioned by feed category. Cadence is a plan benefit
// (community_tiers.recap_cadence): Standard none, Premium weekly,
// VIP daily by seed; the owner can change it per plan in Manage.
// One producer into the one email door (email.ts enqueueEmails):
// prefs, stopped addresses, the daily cap, dedupe and the
// unsubscribe footer all stay owned there. Writing only — no
// lessons/events/quests, no team-alert section (bell only).
import { escapeHtml } from "../../../src/lib/format";
import {
  COMMUNITY_ID, COMMUNITY_PATH,
  communityAbsoluteUrl, communityOriginFor, shortenCommunityHrefs,
} from "./constants";
import {
  communityBrandName, enqueueEmails, makassarDay,
  parseExcludedCategoryIds, resolveOrigin,
} from "./email";
import { getDb, getLevelConfig } from "./store";
import { effectiveTierSql } from "./schema";
import {
  levelForPoints, parseRecapCadence, postGate, effectiveGateAllows,
  type RecapCadence,
} from "./rules";
import {
  bodyExcerpt, legacyTextToPortable, parsePortableText,
  portableToPlain, renderPortableEmailHtml, truncatePortable,
} from "./portable";

export type { RecapCadence };

/** Bounded sweep: recaps enqueued per cadence per cron minute.
 *  Dedupe rows exclude finished members, so the next minute
 *  continues. The candidate scan is wider than the enqueue batch
 *  so members whose recap is empty (checklist/gate) or whose
 *  address is stopped cannot block everyone behind them. */
export const RECAP_SWEEP_BATCH = 50;
export const RECAP_SWEEP_SCAN = 500;
/** Posts shown per category section. */
export const RECAP_POSTS_PER_SECTION = 5;
/** Visible characters of writing per post before Read more. */
export const RECAP_POST_MAX_CHARS = 1500;

export interface RecapSchedule { weeklyDay: number; hour: number }
export const DEFAULT_RECAP_SCHEDULE: RecapSchedule = { weeklyDay: 1, hour: 7 };

const clampDay = (v: unknown): number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6
    ? (v as number) : DEFAULT_RECAP_SCHEDULE.weeklyDay;
const clampHour = (v: unknown): number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23
    ? (v as number) : DEFAULT_RECAP_SCHEDULE.hour;

export interface RecapDue {
  cadence: Exclude<RecapCadence, "none">;
  /** Makassar date the period is keyed by (dedupe). */
  periodKey: string;
  /** Writing window [since, until), anchored to the due instant
   *  so a late cron catch-up never overlaps the next period. */
  since: string;
  until: string;
}

/** Pure due decision for one cadence at `now` (Asia/Makassar,
 *  UTC+8, no DST). Daily: every day at/after the schedule hour,
 *  24h window. Weekly: only on the schedule weekday at/after the
 *  hour, 7-day window. A daily member never also gets weekly. */
export function recapDue(
  cadence: RecapCadence, schedule: RecapSchedule, now: Date,
): RecapDue | null {
  if (cadence === "none") return null;
  const { date, hour } = makassarDay(now);
  if (hour < schedule.hour) return null;
  if (cadence === "weekly") {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday !== schedule.weeklyDay) return null;
  }
  const untilMs = Date.parse(
    `${date}T${String(schedule.hour).padStart(2, "0")}:00:00Z`) - 8 * 3600_000;
  const windowMs = (cadence === "daily" ? 1 : 7) * 86400_000;
  return {
    cadence,
    periodKey: date,
    since: new Date(untilMs - windowMs).toISOString(),
    until: new Date(untilMs).toISOString(),
  };
}

export interface RecapPost {
  id: string; slug: string | null; title: string;
  body: string; body_pt: string | null; image_url: string;
  author_id: string; author_name: string; created_at: string;
  category_id: string | null; category_label: string;
  category_sort: number;
  gate_tier: string | null; gate_level: number;
  category_gate_tier: string | null; category_gate_level: number;
}

export interface RecapSection {
  categoryId: string; label: string; posts: RecapPost[];
}

/** Pure sectioning: the member's subscribed categories only
 *  (excluded ids drop the whole section), gate-checked per post
 *  with the same post gate the feed/broadcast use, sections in
 *  category sort_order, newest first, capped per section. The
 *  author always sees their own post, as in the feed. */
export function recapSections(
  posts: RecapPost[],
  opts: {
    excludedCategoryIds: string[];
    member: { userId: string; tier: string; level: number };
  },
): RecapSection[] {
  const excluded = new Set(opts.excludedCategoryIds);
  const byCategory = new Map<string, RecapSection & { sort: number }>();
  for (const post of posts) {
    const categoryId = post.category_id ?? "";
    if (!categoryId || excluded.has(categoryId)) continue;
    const allowed = post.author_id === opts.member.userId
      || effectiveGateAllows(postGate(post), {
        tier: opts.member.tier, level: opts.member.level,
        activeMember: true,
      });
    if (!allowed) continue;
    let section = byCategory.get(categoryId);
    if (!section) {
      section = {
        categoryId, label: post.category_label || "General",
        posts: [], sort: post.category_sort ?? 0,
      };
      byCategory.set(categoryId, section);
    }
    if (section.posts.length < RECAP_POSTS_PER_SECTION)
      section.posts.push(post);
  }
  return [...byCategory.values()]
    .filter((s) => s.posts.length > 0)
    .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label))
    .map(({ categoryId, label, posts: sectionPosts }) =>
      ({ categoryId, label, posts: sectionPosts }));
}

const postPath = (post: RecapPost): string =>
  `${COMMUNITY_PATH}/feed/${encodeURIComponent(post.slug || post.id)}`;

/** One post's writing for the recap: rich PT truncated to the
 *  per-post budget (never the old 2,000-char whole-email cut),
 *  plain projection for the text version. */
function postWriting(post: RecapPost, home: string): { html: string; text: string } {
  const pt = parsePortableText(post.body_pt)
    ?? legacyTextToPortable(post.body ?? "");
  const truncated = truncatePortable(pt, RECAP_POST_MAX_CHARS);
  return {
    html: shortenCommunityHrefs(renderPortableEmailHtml(truncated, home)),
    text: portableToPlain(truncated).trim()
      || bodyExcerpt(post.body, post.body_pt, RECAP_POST_MAX_CHARS),
  };
}

export interface RecapContent {
  subject: string; heading: string; preheader: string;
  body: string; bodyHtml: string; postCount: number;
}

/** Pure recap render (preview/test door): hero post first
 *  section's newest, then every section in order. Each post
 *  carries its writing plus a Read more link to the post. */
export function renderRecapContent(opts: {
  brand: string; cadence: Exclude<RecapCadence, "none">;
  sections: RecapSection[]; origin: string; dateLabel: string;
}): RecapContent {
  const home = communityOriginFor(opts.origin);
  const postCount = opts.sections.reduce((n, s) => n + s.posts.length, 0);
  const cadenceWord = opts.cadence === "daily" ? "Daily" : "Weekly";
  const subject = `${cadenceWord} recap: ${postCount} new post${postCount === 1 ? "" : "s"} in ${opts.brand}`;
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  let heroDone = false;
  for (const section of opts.sections) {
    htmlParts.push(
      `<h2 style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#5e5953;margin:28px 0 4px">${escapeHtml(section.label)}</h2>`);
    textParts.push(section.label.toUpperCase());
    for (const post of section.posts) {
      const href = communityAbsoluteUrl(postPath(post), opts.origin);
      const writing = postWriting(post, home);
      const hero = !heroDone
        && post.image_url
        && /^(https:\/\/|\/api\/community\/media\/)/.test(post.image_url);
      if (hero) {
        heroDone = true;
        const src = post.image_url.startsWith("http")
          ? post.image_url : `${home}${post.image_url}`;
        htmlParts.push(
          `<p style="margin:12px 0"><a href="${escapeHtml(href)}"><img src="${escapeHtml(src)}" alt="" style="max-width:100%;border-radius:12px"></a></p>`);
      }
      htmlParts.push(
        `<h3 style="font-size:22px;line-height:1.3;margin:18px 0 4px"><a href="${escapeHtml(href)}" style="color:#1c1a18;text-decoration:none">${escapeHtml(post.title)}</a></h3>`
        + (post.author_name
          ? `<p style="font-size:13px;color:#5e5953;margin:0 0 10px">By ${escapeHtml(post.author_name)}</p>` : "")
        + writing.html
        + `<p style="margin:0 0 18px"><a href="${escapeHtml(href)}" style="color:#3f5244;text-decoration:underline;font-size:15px">Read more</a></p>`);
      textParts.push(
        `${post.title}${post.author_name ? `\nBy ${post.author_name}` : ""}\n\n${writing.text}\n\nRead more: ${href}`);
    }
  }
  return {
    subject,
    heading: `${cadenceWord} recap`,
    preheader: `${postCount} new post${postCount === 1 ? "" : "s"} from ${opts.brand} — ${opts.dateLabel}.`,
    body: textParts.join("\n\n---\n\n"),
    bodyHtml: htmlParts.join(""),
    postCount,
  };
}

/** The viewer's recap status for Settings/notifications/MCP:
 *  effective plan, its cadence, and the owner schedule. */
export async function recapStatusForUser(userId: string): Promise<{
  tier: string; cadence: RecapCadence; schedule: RecapSchedule;
}> {
  const db = await getDb();
  const [member, community] = await Promise.all([
    db.prepare(
      `SELECT ${effectiveTierSql("m.community_id", "m.user_id")} AS tier
         FROM community_memberships m
        WHERE m.community_id = ? AND m.user_id = ? AND m.status = 'active'`,
    ).bind(COMMUNITY_ID, userId).first<{ tier: string }>()
      .catch(() => null),
    db.prepare(
      "SELECT recap_weekly_day, recap_weekly_hour FROM community WHERE id = ?",
    ).bind(COMMUNITY_ID)
      .first<{ recap_weekly_day: number; recap_weekly_hour: number }>()
      .catch(() => null),
  ]);
  const tier = member?.tier ?? "standard";
  const tierRow = await db.prepare(
    "SELECT recap_cadence FROM community_tiers WHERE community_id = ? AND slot = ?",
  ).bind(COMMUNITY_ID, tier).first<{ recap_cadence: string }>()
    .catch(() => null);
  return {
    tier,
    cadence: parseRecapCadence(tierRow?.recap_cadence),
    schedule: {
      weeklyDay: clampDay(community?.recap_weekly_day),
      hour: clampHour(community?.recap_weekly_hour),
    },
  };
}

interface RecapMember {
  user_id: string; email: string; tier: string;
  points_total: number; recap_excluded_category_ids: string | null;
}

/** Cron sweep: enqueue due recaps, bounded per minute. Empty
 *  recap (no subscribed, gate-allowed writing in the window) =
 *  no email = 0 credit. Dedupe key recap:<cadence>:<period>:
 *  <user> makes replays and same-day catch-up one email. */
export async function sweepRecap(now = new Date()): Promise<number> {
  const db = await getDb();
  const [community, tierRows] = await Promise.all([
    db.prepare(
      "SELECT recap_weekly_day, recap_weekly_hour FROM community WHERE id = ?",
    ).bind(COMMUNITY_ID)
      .first<{ recap_weekly_day: number; recap_weekly_hour: number }>()
      .catch(() => null),
    db.prepare(
      "SELECT slot, recap_cadence FROM community_tiers WHERE community_id = ?",
    ).bind(COMMUNITY_ID).all<{ slot: string; recap_cadence: string }>()
      .catch(() => ({ results: [] as { slot: string; recap_cadence: string }[] })),
  ]);
  const schedule: RecapSchedule = {
    weeklyDay: clampDay(community?.recap_weekly_day),
    hour: clampHour(community?.recap_weekly_hour),
  };
  const cadenceByTier = new Map(
    (tierRows.results ?? []).map((r) => [r.slot, parseRecapCadence(r.recap_cadence)]));
  const dueByCadence = new Map<string, RecapDue>();
  for (const cadence of new Set(cadenceByTier.values())) {
    const due = recapDue(cadence, schedule, now);
    if (due) dueByCadence.set(cadence, due);
  }
  if (!dueByCadence.size) return 0;

  // Writing in the widest due window, once per sweep; each
  // cadence filters to its own window below.
  const widest = [...dueByCadence.values()]
    .sort((a, b) => a.since.localeCompare(b.since))[0];
  const postRows = await db.prepare(
    `SELECT p.id, p.slug, p.title, p.body, p.body_pt, p.image_url,
            p.author_id, COALESCE(pr.display_name, '') AS author_name,
            p.created_at, p.category_id,
            COALESCE(c.label, '') AS category_label,
            COALESCE(c.sort_order, 0) AS category_sort,
            p.gate_tier, p.gate_level,
            c.gate_tier AS category_gate_tier,
            COALESCE(c.gate_level, 0) AS category_gate_level
       FROM community_posts p
       LEFT JOIN community_categories c
         ON c.id = p.category_id AND c.kind = 'feed'
       LEFT JOIN community_profiles pr ON pr.user_id = p.author_id
      WHERE p.community_id = ? AND p.status = 'published'
        AND p.deleted_at IS NULL AND p.category_id IS NOT NULL
        AND c.id IS NOT NULL
        AND p.created_at >= ? AND p.created_at < ?
      ORDER BY c.sort_order ASC, c.label ASC,
               p.created_at DESC, p.id DESC
      LIMIT 500`,
  ).bind(COMMUNITY_ID, widest.since, widest.until)
    .all<RecapPost>().catch(() => ({ results: [] as RecapPost[] }));
  const posts = postRows.results ?? [];
  if (!posts.length) return 0;

  const [brand, origin, levelConfig] = await Promise.all([
    communityBrandName(), resolveOrigin(), getLevelConfig(),
  ]);
  const dateLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Makassar", weekday: "long", day: "numeric",
    month: "long", year: "numeric",
  }).format(now);
  let queued = 0;
  for (const due of dueByCadence.values()) {
    const tiers = [...cadenceByTier.entries()]
      .filter(([, c]) => c === due.cadence).map(([slot]) => slot);
    if (!tiers.length) continue;
    const dedupePrefix = `recap:${due.cadence}:${due.periodKey}`;
    const members = await db.prepare(
      `SELECT m.user_id, m.email,
              ${effectiveTierSql("m.community_id", "m.user_id")} AS tier,
              m.points_total, p.recap_excluded_category_ids
         FROM community_memberships m
         LEFT JOIN community_notification_prefs p
           ON p.community_id = m.community_id AND p.user_id = m.user_id
        WHERE m.community_id = ? AND m.status = 'active'
          AND m.email <> ''
          AND ${effectiveTierSql("m.community_id", "m.user_id")}
              IN (${tiers.map(() => "?").join(",")})
          AND COALESCE(p.recap_enabled, 1) <> 0
          AND NOT EXISTS (
            SELECT 1 FROM community_email_outbox o
             WHERE o.dedupe_key = ? || ':' || m.user_id)
        ORDER BY m.user_id ASC LIMIT ?`,
    ).bind(COMMUNITY_ID, ...tiers, dedupePrefix, RECAP_SWEEP_SCAN)
      .all<RecapMember>().catch(() => ({ results: [] as RecapMember[] }));
    const windowPosts = posts.filter(
      (p) => p.created_at >= due.since && p.created_at < due.until);
    let queuedCadence = 0;
    for (const member of members.results ?? []) {
      if (queuedCadence >= RECAP_SWEEP_BATCH) break;
      const sections = recapSections(windowPosts, {
        excludedCategoryIds:
          parseExcludedCategoryIds(member.recap_excluded_category_ids),
        member: {
          userId: member.user_id, tier: member.tier,
          level: levelForPoints(member.points_total ?? 0, levelConfig),
        },
      });
      if (!sections.length) continue; // empty recap: no email
      const content = renderRecapContent({
        brand, cadence: due.cadence, sections, origin, dateLabel,
      });
      const sent = await enqueueEmails({
        kind: "recap", category: "recap",
        recipients: [{ user_id: member.user_id, email: member.email }],
        content: {
          subject: content.subject, heading: content.heading,
          preheader: content.preheader,
          intro: `Your ${due.cadence} recap from ${brand} — ${dateLabel}.`,
          body: content.body, bodyHtml: content.bodyHtml,
          ctaLabel: "Open the community", ctaPath: COMMUNITY_PATH,
          footerReason:
            `You receive this ${due.cadence} recap because your plan includes it. `
            + "Choose your categories in Settings.",
        },
        dedupePrefix, brand,
      });
      queued += sent;
      queuedCadence += sent;
    }
  }
  return queued;
}

// Gate parity note: broadcast (emailGateAllows) and recap both
// read the rules.ts gate; recap uses postGate because a post
// inside a gated category must not leak past the category gate.
