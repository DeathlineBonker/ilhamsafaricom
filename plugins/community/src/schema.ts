// Slice 1 schema: the community parent plus its first two children.
// Later slices add their own tables; nothing is created before it is needed.
import {
  COMMUNITY_DESCRIPTION, COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_SLUG,
  EDITOR_ROLE, adminRoleSql, staffRoleSql,
} from "./constants";
import { migrateStackedGrants, type EntitlementGrant, type OfferRow } from "./rules";
import {
  downgradePortableToProfile, legacyTextToPortable, tiptapJsonToPortable,
  validatePortableText, type PortableProfile,
} from "./portable";

export type D1Prepared = {
  bind(...values: unknown[]): D1Prepared;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
};
export type D1DatabaseLike = {
  prepare(query: string): D1Prepared;
  /** D1 batch: statements run sequentially in ONE transaction —
   *  all land or all roll back. Optional so test shims without it
   *  fall back to sequential runs in a crash-safe order. */
  batch?(statements: D1Prepared[]): Promise<unknown[]>;
};

/**
 * SQL fragment resolving the community owner for a community-id
 * expression (e.g. "m.community_id"). Explicit owner_user_id wins;
 * the earliest-joined active member is only the fallback while
 * owner_user_id is NULL (fresh database before anyone claims it).
 * Before v14 ownership was ALWAYS the earliest member, so it could
 * silently shift when that member left or was removed, and there was
 * no way to say who the owner actually is.
 */
export function ownerUserIdSql(communityIdExpr: string): string {
  // ONE owner definition: explicit owner_user_id only. No earliest-admin
  // fallback — unset means no owner yet, never a silent crown.
  return `(SELECT c.owner_user_id FROM community c WHERE c.id = ${communityIdExpr})`;
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS community (
     id TEXT PRIMARY KEY,
     slug TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     visibility TEXT NOT NULL DEFAULT 'public',
     owner_user_id TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_memberships (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     user_id TEXT NOT NULL,
     email TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'active',
     joined_at TEXT NOT NULL,
     UNIQUE (community_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_memberships_community
     ON community_memberships (community_id, joined_at)`,
  `CREATE TABLE IF NOT EXISTS community_profiles (
     user_id TEXT PRIMARY KEY,
     display_name TEXT NOT NULL DEFAULT '',
     bio TEXT NOT NULL DEFAULT '',
     avatar_url TEXT NOT NULL DEFAULT '',
     avatar_source TEXT NOT NULL DEFAULT 'provider',
     timezone TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL
   )`,
];

const FEED_DDL = [
  `CREATE TABLE IF NOT EXISTS community_categories (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     slug TEXT NOT NULL,
     label TEXT NOT NULL,
     sort_order INTEGER NOT NULL DEFAULT 0,
     UNIQUE (community_id, slug)
   )`,
  `CREATE TABLE IF NOT EXISTS community_posts (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     author_id TEXT NOT NULL,
     category_id TEXT,
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'pending',
     pinned INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_posts_feed
     ON community_posts (community_id, status, pinned, created_at)`,
  `CREATE TABLE IF NOT EXISTS community_comments (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     post_id TEXT NOT NULL REFERENCES community_posts(id),
     parent_id TEXT,
     author_id TEXT NOT NULL,
     body TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'pending',
     created_at TEXT NOT NULL,
     deleted_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_comments_post
     ON community_comments (post_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS community_likes (
     community_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     target_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (user_id, target_type, target_id)
   )`,
  // P0: like_count counts by target; PK prefix (user_id,...) cannot serve
  // it, so every feed load full-scanned community_likes per post.
  `CREATE INDEX IF NOT EXISTS idx_community_likes_target
     ON community_likes (target_type, target_id)`,
];

const TIER_DDL = [
  `CREATE TABLE IF NOT EXISTS community_tiers (
     community_id TEXT NOT NULL REFERENCES community(id),
     slot TEXT NOT NULL,
     benefits TEXT NOT NULL DEFAULT '',
     active INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (community_id, slot)
   )`,
  `CREATE TABLE IF NOT EXISTS community_overrides (
     community_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     resource_type TEXT NOT NULL,
     resource_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (user_id, resource_type, resource_id)
   )`,
];

const INVITE_DDL = [
  `CREATE TABLE IF NOT EXISTS community_invites (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     code TEXT NOT NULL UNIQUE,
     tier TEXT NOT NULL DEFAULT 'standard',
     email TEXT,
     max_uses INTEGER NOT NULL DEFAULT 1,
     uses INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'active',
     created_at TEXT NOT NULL,
     expires_at TEXT
   )`,
];

const CLASSROOM_DDL = [
  `CREATE TABLE IF NOT EXISTS community_courses (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     sort_order INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'published',
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_lessons (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL,
     course_id TEXT NOT NULL REFERENCES community_courses(id),
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     video_url TEXT NOT NULL DEFAULT '',
     video_aspect TEXT NOT NULL DEFAULT '',
     sort_order INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_progress (
     user_id TEXT NOT NULL,
     lesson_id TEXT NOT NULL,
     completed_at TEXT NOT NULL,
     PRIMARY KEY (user_id, lesson_id)
   )`,
];

const CLASSROOM_V2_DDL = [
  `CREATE TABLE IF NOT EXISTS community_modules (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL,
     course_id TEXT NOT NULL,
     title TEXT NOT NULL,
     sort_order INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,
];


const CALENDAR_DDL = [
  `CREATE TABLE IF NOT EXISTS community_events (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     starts_at TEXT NOT NULL,
     ends_at TEXT NOT NULL,
     timezone TEXT NOT NULL DEFAULT 'Asia/Singapore',
     location TEXT NOT NULL DEFAULT '',
     join_url TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'draft',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_events_start
     ON community_events (community_id, status, starts_at)`,
  `CREATE TABLE IF NOT EXISTS community_rsvps (
     community_id TEXT NOT NULL,
     event_id TEXT NOT NULL REFERENCES community_events(id),
     user_id TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'going',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (event_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_rsvps_event
     ON community_rsvps (event_id, status)`,
];

const GAMIFICATION_DDL = [
  `CREATE TABLE IF NOT EXISTS community_point_events (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     source TEXT NOT NULL,
     points INTEGER NOT NULL,
     dedupe_key TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_points_user
     ON community_point_events (community_id, user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS community_quests (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     points INTEGER NOT NULL DEFAULT 10,
     status TEXT NOT NULL DEFAULT 'draft',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_quests_status
     ON community_quests (community_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS community_quest_submissions (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL,
     quest_id TEXT NOT NULL REFERENCES community_quests(id),
     user_id TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     link_url TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'pending',
     review_note TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     reviewed_at TEXT,
     reviewed_by TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_community_submissions_queue
     ON community_quest_submissions (community_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_community_submissions_user
     ON community_quest_submissions (quest_id, user_id, created_at)`,
];

let ready: Promise<void> | null = null;

/** Test-only: simulate a fresh isolate. */
export function __resetSchemaReadyForTests(): void { ready = null; }

// Idempotent: safe on every request, runs the DDL once per Worker isolate.

const REVIEW_DDL = [
  `CREATE TABLE IF NOT EXISTS community_reviews (
     id TEXT PRIMARY KEY,
     community_id TEXT NOT NULL REFERENCES community(id),
     user_id TEXT NOT NULL,
     rating INTEGER NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'visible',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (community_id, user_id)
   )`,
  // Pagination phase 1 (v47): reviews list index — both sort orders
  // (top: rating, created_at, id; recent: created_at, id) served
  // without scan+sort.
  `CREATE INDEX IF NOT EXISTS idx_community_reviews_list
     ON community_reviews (community_id, status, rating DESC, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_community_reviews_recent
     ON community_reviews (community_id, status, created_at DESC, id DESC)`,
];

// Bump when DDL/backfill below changes. Cold isolates check this first:
// one tiny table + one SELECT instead of ~40 DDL/PRAGMA statements plus
// full-table backfill scans over likes/progress on every new isolate.
export const SCHEMA_VERSION = 58;

/**
 * SQL fragments for the member's ONE active plan (v17). The plan lives
 * on the membership row (tier/tier_expires_at + pending_* for a
 * scheduled downgrade); grants are ledger/history only and are never
 * read here, so no fallback tier can reappear. A due pending plan
 * resolves as active even before lazy/cron materialization, and a
 * timed plan stays readable through its 3-day grace window
 * (read-only enforcement is in the write paths). Expiry compares
 * against ISO-formatted now: SQLite datetime('now') uses a space
 * separator, which string-compares wrong against ISO 'T...Z' values.
 */
const planPendingDue = `(plan_m.pending_tier IS NOT NULL AND plan_m.pending_starts_at IS NOT NULL
     AND plan_m.pending_starts_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     AND (plan_m.tier = 'standard'
       OR (plan_m.tier_expires_at IS NOT NULL
         AND plan_m.tier_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))))`;
const planPendingLive = `(plan_m.pending_tier IN ('premium', 'vip')
     AND (plan_m.pending_duration_days IS NULL
       OR julianday(plan_m.pending_starts_at) + plan_m.pending_duration_days + 3 > julianday('now')))`;
const planLive = `(plan_m.tier IN ('premium', 'vip')
     AND (plan_m.tier_expires_at IS NULL
       OR plan_m.tier_expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-3 days')))`;
export function effectiveTierSql(communityExpr: string, userExpr: string): string {
  return `COALESCE((SELECT CASE
       WHEN ${planPendingDue} THEN CASE WHEN ${planPendingLive} THEN plan_m.pending_tier ELSE 'standard' END
       WHEN ${planLive} THEN plan_m.tier ELSE 'standard' END
     FROM community_memberships plan_m
     WHERE plan_m.community_id = ${communityExpr} AND plan_m.user_id = ${userExpr}), 'standard')`;
}
export function effectiveTierExpirySql(communityExpr: string, userExpr: string): string {
  return `(SELECT CASE
       WHEN ${planPendingDue} THEN CASE
         WHEN ${planPendingLive} AND plan_m.pending_duration_days IS NOT NULL
           THEN strftime('%Y-%m-%dT%H:%M:%SZ', plan_m.pending_starts_at,
             '+' || plan_m.pending_duration_days || ' days')
         ELSE NULL END
       WHEN ${planLive} THEN plan_m.tier_expires_at ELSE NULL END
     FROM community_memberships plan_m
     WHERE plan_m.community_id = ${communityExpr} AND plan_m.user_id = ${userExpr})`;
}

// v13 production bootstrap: the community row must exist before anything
// that references it. Tier seeding below inserts community_tiers rows
// with a foreign key to community(id); on a fresh database the old order
// (community seeded last, after tiers) failed the FK check, so
// ensureSchema threw on every request and the community page 404'd forever.
// INSERT OR IGNORE does not bypass foreign-key failures. Idempotent, so
// it also heals a database whose schema_version is current but whose
// community row is missing.
async function seedCommunity(db: D1DatabaseLike): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO community (id, slug, name, description, visibility, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'public', ?, ?)`,
    )
    .bind(COMMUNITY_ID, COMMUNITY_SLUG, COMMUNITY_NAME, COMMUNITY_DESCRIPTION, now, now)
    .run();
  await Promise.all(["standard", "premium", "vip"].map((slot) =>
    db.prepare("INSERT OR IGNORE INTO community_tiers (community_id, slot) VALUES (?, ?)").bind(COMMUNITY_ID, slot).run()));
}

export function ensureSchema(db: D1DatabaseLike): Promise<void> {
  // Kontrak B: the steady-state read path writes NOTHING. A cold
  // isolate pays one version SELECT; DDL + seed run only when the
  // schema is actually behind (fresh/behind database = boot/migration
  // work, still self-healing, never per-render). Previously every
  // cold isolate paid CREATE + SELECT + 4 seed INSERTs before its
  // first read, contending with readers on single-threaded D1.
  // A current-version database whose community row was deleted now
  // fails loud (community unavailable) instead of silently healing
  // on a read -- that is the declared trade.
  ready ??= (async () => {
    let version = 0;
    try {
      const versionRow = await db
        .prepare("SELECT value FROM community_schema_meta WHERE key = 'schema_version'")
        .first<{ value: string }>();
      version = Number(versionRow?.value ?? 0);
    } catch {
      version = 0; // meta table absent: fresh database, full path below
    }
    if (version >= SCHEMA_VERSION) return;
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS community_schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    ).run();
    // Two parallel waves: tables first, then indexes. Index DDL is NOT
    // independent of its table — firing everything at once raced index
    // creation ahead of the new community_events/community_rsvps tables
    // (Slice 6), D1 rejected with "no such table", and every community
    // route 404'd. Existing tables masked this: their indexes never raced.
    const all = [...DDL, ...FEED_DDL, ...TIER_DDL, ...INVITE_DDL, ...CLASSROOM_DDL, ...CLASSROOM_V2_DDL, ...CALENDAR_DDL, ...GAMIFICATION_DDL, ...REVIEW_DDL];
    const isIndex = (s: string) => /^\s*CREATE INDEX/i.test(s);
    await Promise.all(all.filter((s) => !isIndex(s)).map((statement) => db.prepare(statement).run()));
    await Promise.all(all.filter(isIndex).map((statement) => db.prepare(statement).run()));
    // Parent row first: every later seed/backfill may reference it.
    await seedCommunity(db);
    // Minimal starter categories, only when none exist (a fresh
    // production database); never resurrects categories an admin deleted
    // once any category remains.
    const categoryCount = await db
      .prepare("SELECT COUNT(*) AS n FROM community_categories WHERE community_id = ?")
      .bind(COMMUNITY_ID)
      .first<{ n: number }>();
    const categoriesWereEmpty = (categoryCount?.n ?? 0) === 0;
    if (categoriesWereEmpty) {
      const starters: Array<[string, string]> = [
        ["announcements", "Announcements"],
        ["introductions", "Introductions"],
        ["general-discussion", "General discussion"],
        ["wins", "Wins"],
        ["ask-the-owner", "Ask the owner"],
      ];
      await Promise.all(starters.map(([slug, label], i) =>
        db.prepare(
          "INSERT OR IGNORE INTO community_categories (id, community_id, slug, label, sort_order) VALUES (?, ?, ?, ?, ?)",
        ).bind(`${COMMUNITY_ID}-${slug}`, COMMUNITY_ID, slug, label, i + 1).run()));
    }
    // Slice 2 migration: trusted flag on memberships (guarded, idempotent).
    const cols = await db.prepare("PRAGMA table_info(community_memberships)").all<{ name: string }>();
    if (!(cols.results ?? []).some((c) => c.name === "tier")) {
      await db
        .prepare("ALTER TABLE community_memberships ADD COLUMN tier TEXT NOT NULL DEFAULT 'standard'")
        .run();
    }
    if (!(cols.results ?? []).some((c) => c.name === "trusted")) {
      await db
        .prepare("ALTER TABLE community_memberships ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0")
        .run();
    }
    // Slice 5.5 columns (guarded, idempotent).
    const addColumn = async (table: string, column: string, ddl: string) => {
      const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      if (!(info.results ?? []).some((c) => c.name === column)) {
        await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run();
      }
    };
    // D6: legacy columns dropped at v33 may not exist (fresh DB) or
    // may still exist (pre-v33 DB); legacy backfills below guard on it.
    const hasColumn = async (table: string, column: string): Promise<boolean> => {
      const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      return (info.results ?? []).some((c) => c.name === column);
    };
    await addColumn("community_courses", "cover_url", "cover_url TEXT NOT NULL DEFAULT ''");
    await addColumn("community_events", "cover_url", "cover_url TEXT NOT NULL DEFAULT ''");
    // Admin Depth C: community settings columns + posts author index.
    await addColumn("community", "cover_url", "cover_url TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "logo_url", "logo_url TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "tagline", "tagline TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "accent_color", "accent_color TEXT NOT NULL DEFAULT ''");
    // Personalization phase 2 (v50): owner links/rules/welcome.
    await addColumn("community", "links_json", "links_json TEXT NOT NULL DEFAULT '[]'");
    await addColumn("community", "rules_pt", "rules_pt TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "welcome_message", "welcome_message TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "join_mode", "join_mode TEXT NOT NULL DEFAULT 'open'");
    await addColumn("community", "moderation_default", "moderation_default TEXT NOT NULL DEFAULT 'first_time'");
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_community_posts_author ON community_posts (community_id, author_id)").run();
    // Admin Depth A: indexes for member management at scale + admin action log.
    // Runs after the tier/trusted column migrations above.
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_memberships_email ON community_memberships (community_id, email)",
      "CREATE INDEX IF NOT EXISTS idx_community_memberships_tier ON community_memberships (community_id, tier, status)",
      "CREATE INDEX IF NOT EXISTS idx_community_invites_status ON community_invites (community_id, status, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_lessons_course ON community_lessons (course_id, sort_order)",
      "CREATE INDEX IF NOT EXISTS idx_community_progress_lesson ON community_progress (lesson_id)",
      `CREATE TABLE IF NOT EXISTS community_admin_log (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, actor TEXT NOT NULL,
         action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
         created_at TEXT NOT NULL)`,
    ]) await db.prepare(statement).run();
    await addColumn("community_lessons", "module_id", "module_id TEXT");
    // Feed Depth: post image + edited marker (guarded, idempotent).
    await addColumn("community_posts", "image_url", "image_url TEXT NOT NULL DEFAULT ''");
    await addColumn("community_posts", "edited_at", "edited_at TEXT");
    // P2: points aggregate (directory reads it instead of SUM over all
    // point events) + upload registry for quota/orphan cleanup.
    await addColumn("community_memberships", "points_total", "points_total INTEGER NOT NULL DEFAULT 0");
    // P1-9: quest points snapshot at submission time (NULL = legacy row,
    // falls back to the quest's current points).
    await addColumn("community_quest_submissions", "points_snapshot", "points_snapshot INTEGER");
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_uploads (
         key TEXT PRIMARY KEY, user_id TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0,
         created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_community_uploads_user ON community_uploads (user_id, created_at)",
      `UPDATE community_memberships SET points_total = COALESCE((
         SELECT SUM(points) FROM community_point_events pe
         WHERE pe.community_id = community_memberships.community_id
           AND pe.user_id = community_memberships.user_id), 0)`,
    ]) await db.prepare(statement).run();
    // Media R3 metadata (additive; legacy rows kind NULL = image era).
    for (const [col, ddl] of [
      ["kind", "kind TEXT"], ["mime", "mime TEXT"], ["name", "name TEXT"],
      ["width", "width INTEGER"], ["height", "height INTEGER"],
      ["duration", "duration INTEGER"],
    ] as const) await addColumn("community_uploads", col, ddl);

    // Fixed tier slots are seeded by seedCommunity() above, so
    // listTiers() stays a pure read.

    // Slice 7 backfill: points for likes/progress that predate point events.
    await db.prepare(
      `INSERT OR IGNORE INTO community_point_events (id, community_id, user_id, source, points, dedupe_key, created_at)
       SELECT 'bf-' || l.target_type || '-' || l.user_id || '-' || l.target_id, l.community_id,
              CASE l.target_type WHEN 'post' THEN p.author_id ELSE cm.author_id END,
              'like_' || l.target_type, 1,
              'like_' || l.target_type || ':' || l.user_id || ':' || l.target_id, l.created_at
       FROM community_likes l
       LEFT JOIN community_posts p ON l.target_type = 'post' AND p.id = l.target_id
       LEFT JOIN community_comments cm ON l.target_type = 'comment' AND cm.id = l.target_id
       WHERE COALESCE(p.author_id, cm.author_id) IS NOT NULL
         AND COALESCE(p.author_id, cm.author_id) != l.user_id`,
    ).run();
    await db.prepare(
      `INSERT OR IGNORE INTO community_point_events (id, community_id, user_id, source, points, dedupe_key, created_at)
       SELECT 'bf-lesson-' || user_id || '-' || lesson_id, ?, user_id, 'lesson', 2,
              'lesson:' || user_id || ':' || lesson_id, completed_at
       FROM community_progress`,
    ).bind(COMMUNITY_ID).run();
    // P1: period leaderboard aggregation index + FTS5 post search.
    // Standalone FTS table (post_id unindexed) kept in sync by triggers;
    // search still filters status/visibility on community_posts itself.
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_points_period ON community_point_events (community_id, created_at, user_id)",
      "CREATE VIRTUAL TABLE IF NOT EXISTS community_posts_fts USING fts5(post_id UNINDEXED, title, body)",
      `CREATE TRIGGER IF NOT EXISTS trg_posts_fts_insert AFTER INSERT ON community_posts BEGIN
         INSERT INTO community_posts_fts (post_id, title, body) VALUES (new.id, new.title, new.body); END`,
      `CREATE TRIGGER IF NOT EXISTS trg_posts_fts_update AFTER UPDATE OF title, body ON community_posts BEGIN
         DELETE FROM community_posts_fts WHERE post_id = old.id;
         INSERT INTO community_posts_fts (post_id, title, body) VALUES (new.id, new.title, new.body); END`,
      `CREATE TRIGGER IF NOT EXISTS trg_posts_fts_delete AFTER DELETE ON community_posts BEGIN
         DELETE FROM community_posts_fts WHERE post_id = old.id; END`,
    ]) await db.prepare(statement).run();
    const ftsCount = await db.prepare("SELECT COUNT(*) AS n FROM community_posts_fts").first<{ n: number }>();
    if ((ftsCount?.n ?? 0) === 0) {
      await db.prepare(
        "INSERT INTO community_posts_fts (post_id, title, body) SELECT id, title, body FROM community_posts",
      ).run();
    }
    // P2: in-app notifications + member reports.
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_notifications (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         actor_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
         href TEXT NOT NULL DEFAULT '', read_at TEXT, created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_community_notifications_user ON community_notifications (user_id, read_at, created_at)",
      `CREATE TABLE IF NOT EXISTS community_reports (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, reporter_id TEXT NOT NULL,
         target_type TEXT NOT NULL, target_id TEXT NOT NULL,
         reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
         created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_community_reports_open ON community_reports (community_id, status, created_at)",
    ]) await db.prepare(statement).run();
    // v7: critical-setting email confirmations (visibility/join mode).
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS community_setting_confirmations (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, changes TEXT NOT NULL,
         token_hash TEXT NOT NULL, requested_by TEXT NOT NULL, email TEXT NOT NULL,
         expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL)`,
    ).run();
    // v8 conversion gate: gate fields on course/module/lesson. Existing
    // courses keep behavior (gate from the legacy tier mirror, standard
    // -> member; mirror dropped at v33); modules/lessons inherit.
    for (const table of ["community_courses", "community_modules", "community_lessons"]) {
      await addColumn(table, "gate_tier", "gate_tier TEXT");
      await addColumn(table, "gate_level", "gate_level INTEGER NOT NULL DEFAULT 0");
      await addColumn(table, "gate_mode", `gate_mode TEXT NOT NULL DEFAULT '${table === "community_courses" ? "custom" : "inherit"}'`);
    }
    if (await hasColumn("community_courses", "required_tier")) {
      await db.prepare(
        `UPDATE community_courses SET gate_tier = CASE required_tier
           WHEN 'premium' THEN 'premium' WHEN 'vip' THEN 'vip' ELSE 'member' END
         WHERE gate_tier IS NULL`,
      ).run();
    }
    // v9 Gate Stage 3: level gates on post/comment/leaderboard (0 = off,
    // preserving current behavior) + gate_level on quests/events so the
    // leaderboard ladder can show what each level unlocks.
    await addColumn("community", "post_min_level", "post_min_level INTEGER NOT NULL DEFAULT 0");
    await addColumn("community", "comment_min_level", "comment_min_level INTEGER NOT NULL DEFAULT 0");
    await addColumn("community", "leaderboard_min_level", "leaderboard_min_level INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_quests", "gate_level", "gate_level INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_events", "gate_level", "gate_level INTEGER NOT NULL DEFAULT 0");
    // v10 feed parity: persistent post slug permalink. Backfill from title
    // with numeric suffix on collision; slug never changes on later edits.
    await addColumn("community_posts", "slug", "slug TEXT");
    await db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_community_posts_slug ON community_posts (community_id, slug) WHERE slug IS NOT NULL",
    ).run();
    const slugless = await db.prepare(
      "SELECT id, title FROM community_posts WHERE slug IS NULL OR slug = '' ORDER BY created_at ASC",
    ).all<{ id: string; title: string }>();
    const taken = new Set(((await db.prepare(
      "SELECT slug FROM community_posts WHERE slug IS NOT NULL AND slug != ''",
    ).all<{ slug: string }>()).results ?? []).map((r) => r.slug));
    const { slugifyPostTitle } = await import("./rules");
    for (const row of (slugless.results ?? []).filter((r) => typeof r?.id === 'string' && typeof r?.title === 'string')) {
      const base = slugifyPostTitle(row.title);
      let slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      taken.add(slug);
      await db.prepare("UPDATE community_posts SET slug = ? WHERE id = ?").bind(slug, row.id).run();
    }
    // v11 share/mobile/post: one pinned comment per post (post author or
    // staff pins; NULL = none). Additive, existing posts unaffected.
    await addColumn("community_posts", "pinned_comment_id", "pinned_comment_id TEXT");
    // v12 email notifications Phase 1+2: outbox queue (Mailketing sends
    // one recipient per call), member prefs + hashed unsubscribe token,
    // announcement broadcast brake. Tables before their indexes.
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_email_outbox (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         email TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
         subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT NOT NULL,
         status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
         dedupe_key TEXT NOT NULL UNIQUE, scheduled_at TEXT NOT NULL,
         claimed_at TEXT, message_id TEXT, priority INTEGER,
         sent_at TEXT, last_error TEXT, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS community_email_drain_log (
         id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
         sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
         retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS community_notification_prefs (
         community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         announcements INTEGER NOT NULL DEFAULT 1, quests INTEGER NOT NULL DEFAULT 1,
         admin_alerts INTEGER NOT NULL DEFAULT 1, welcome INTEGER NOT NULL DEFAULT 1,
         email_all INTEGER NOT NULL DEFAULT 1,
         unsubscribe_token_hash TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
         PRIMARY KEY (community_id, user_id))`,
    ]) await db.prepare(statement).run();
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_email_outbox_drain ON community_email_outbox (community_id, status, priority, scheduled_at, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_prefs_token ON community_notification_prefs (unsubscribe_token_hash)",
    ]) await db.prepare(statement).run();
    await addColumn("community", "broadcast_min_interval_hours", "broadcast_min_interval_hours INTEGER NOT NULL DEFAULT 72");
    await addColumn("community", "last_broadcast_at", "last_broadcast_at TEXT");
    await addColumn("community", "site_origin", "site_origin TEXT NOT NULL DEFAULT ''");
    // v14 explicit owner: owner_user_id replaces "earliest member is
    // owner" derivation. Backfill preserves current behavior exactly
    // (earliest active member becomes the explicit owner); afterwards
    // ownership only changes via transferOwnership(). NULL stays only
    // when no active member exists yet — claimOwnerIfUnset claims it
    // for the first active admin, reads fall back to earliest meanwhile.
    await addColumn("community", "owner_user_id", "owner_user_id TEXT");
    await db.prepare(
      `UPDATE community SET owner_user_id = (
         SELECT m.user_id FROM community_memberships m
         WHERE m.community_id = community.id AND m.status = 'active'
         ORDER BY m.joined_at ASC, m.user_id ASC LIMIT 1)
       WHERE owner_user_id IS NULL`,
    ).run();
    // v15 foundation: prepaid entitlement + onboarding.
    await addColumn("community_memberships", "tier_expires_at", "tier_expires_at TEXT");
    await addColumn("community_memberships", "onboarded_at", "onboarded_at TEXT");
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_tier_offers (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, tier TEXT NOT NULL,
         duration_days INTEGER, price_idr INTEGER NOT NULL DEFAULT 0,
         active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0)`,
      "CREATE INDEX IF NOT EXISTS idx_tier_offers ON community_tier_offers (community_id, tier, active)",
    ]) await db.prepare(statement).run();
    // Seed lifetime offers from legacy per-tier prices (grandfather
    // selling behaviour; column dropped at v33).
    if (await hasColumn("community_tiers", "price_idr")) {
      await db.prepare(
        `INSERT OR IGNORE INTO community_tier_offers (id, community_id, tier, duration_days, price_idr, active)
         SELECT community_id || ':' || slot || ':lifetime', community_id, slot, NULL, price_idr, active
         FROM community_tiers WHERE price_idr > 0 AND slot != 'standard'`,
      ).run();
    }
    // v16 entitlement grants (A2): one explicit-duration grant row per
    // paid-tier grant (payment/invite/assign/bulk), so a timed
    // higher tier expiring falls back to a lifetime lower tier instead
    // of Standard. Memberships tier/tier_expires_at become a mirror of
    // the effective grant; reads resolve through the grants table.
    // source_ref makes fulfillment idempotent (one grant per order).
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_entitlement_grants (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         tier TEXT NOT NULL, duration_days INTEGER, expires_at TEXT,
         source TEXT NOT NULL DEFAULT 'admin', source_ref TEXT,
         actor TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, revoked_at TEXT)`,
      "CREATE INDEX IF NOT EXISTS idx_entitlement_grants_user ON community_entitlement_grants (community_id, user_id, revoked_at, expires_at)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_entitlement_grants_source_ref ON community_entitlement_grants (source, source_ref) WHERE source_ref IS NOT NULL",
    ]) await db.prepare(statement).run();
    // Invite access duration: days, or NULL = lifetime. Existing invites
    // keep NULL — they were issued as a lifetime promise (grandfathered);
    // new invites must choose explicitly in the API/UI.
    await addColumn("community_invites", "duration_days", "duration_days INTEGER");
    // Backfill one grant per member holding a paid tier today, preserving
    // expiry exactly (NULL expiry = the lifetime they already have).
    // Deterministic id + source_ref make this idempotent across retries;
    // members already granted under A2 are untouched.
    await db.prepare(
      `INSERT OR IGNORE INTO community_entitlement_grants
         (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at)
       SELECT 'backfill:' || community_id || ':' || user_id, community_id, user_id,
              tier, NULL, tier_expires_at, 'backfill',
              'backfill:' || community_id || ':' || user_id, 'migration',
              strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       FROM community_memberships
       WHERE tier IN ('premium', 'vip') AND status != 'left'`,
    ).run();
    // v17 one active plan + unified resource gate.
    // Membership row becomes the plan: tier/tier_expires_at (active),
    // pending_* (scheduled downgrade), plan_*_basis (price basis for
    // upgrade credit). Grants stay as ledger/history (+ amount/credit).
    await addColumn("community_memberships", "pending_tier", "pending_tier TEXT");
    await addColumn("community_memberships", "pending_duration_days", "pending_duration_days REAL");
    await addColumn("community_memberships", "pending_starts_at", "pending_starts_at TEXT");
    await addColumn("community_memberships", "pending_price_idr", "pending_price_idr INTEGER");
    await addColumn("community_memberships", "plan_price_idr", "plan_price_idr INTEGER");
    await addColumn("community_memberships", "plan_duration_days", "plan_duration_days REAL");
    await addColumn("community_entitlement_grants", "amount_idr", "amount_idr INTEGER");
    await addColumn("community_entitlement_grants", "credit_days", "credit_days REAL");
    // Unified gate {audience, level} on quest/event/category/post.
    // Category default 'free' preserves the public feed; post NULL
    // inherits its category. Quest/event gate backfill from the
    // legacy tier mirror (dropped at v33).
    await addColumn("community_quests", "gate_tier", "gate_tier TEXT");
    await addColumn("community_events", "gate_tier", "gate_tier TEXT");
    await addColumn("community_categories", "gate_tier", "gate_tier TEXT");
    await addColumn("community_categories", "gate_level", "gate_level INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_categories", "gate_read_only", "gate_read_only INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_posts", "gate_tier", "gate_tier TEXT");
    await addColumn("community_posts", "gate_level", "gate_level INTEGER NOT NULL DEFAULT 0");
    for (const table of ["community_quests", "community_events"]) {
      if (await hasColumn(table, "required_tier")) {
        await db.prepare(
          `UPDATE ${table} SET gate_tier = CASE required_tier
             WHEN 'premium' THEN 'premium' WHEN 'vip' THEN 'vip' ELSE 'member' END
           WHERE gate_tier IS NULL`,
        ).run();
      }
    }
    for (const statement of [
      "UPDATE community_categories SET gate_tier = 'free' WHERE gate_tier IS NULL",
      // Owner pricing is 30/365/lifetime only: retire free-form offers.
      `UPDATE community_tier_offers SET active = 0
       WHERE tier = 'standard' OR (duration_days IS NOT NULL AND duration_days NOT IN (30, 365))`,
    ]) await db.prepare(statement).run();
    // Stacked grants -> one plan per member (migrateStackedGrants:
    // highest tier, lower value converted to credit days or preserved
    // as a pending plan; grant history rows are untouched).
    {
      const offerRows = (await db.prepare(
        "SELECT id, tier, duration_days, price_idr, active, sort_order FROM community_tier_offers WHERE community_id = ?",
      ).bind(COMMUNITY_ID).all<OfferRow>()).results ?? [];
      const offers = offerRows.filter((o) => o && typeof o.tier === "string");
      const memberRows = (await db.prepare(
        `SELECT user_id, status, tier, tier_expires_at FROM community_memberships
         WHERE community_id = ?`,
      ).bind(COMMUNITY_ID).all<{ user_id: string; status: string; tier: string; tier_expires_at: string | null }>()).results ?? [];
      const grantRows = (await db.prepare(
        `SELECT user_id, tier, expires_at, revoked_at FROM community_entitlement_grants
         WHERE community_id = ? AND revoked_at IS NULL`,
      ).bind(COMMUNITY_ID).all<EntitlementGrant & { user_id: string }>()).results ?? [];
      const grantsByUser = new Map<string, EntitlementGrant[]>();
      for (const g of grantRows) {
        if (!g || typeof g.user_id !== "string" || typeof g.tier !== "string") continue;
        (grantsByUser.get(g.user_id) ?? grantsByUser.set(g.user_id, []).get(g.user_id)!).push(g);
      }
      const now = new Date();
      for (const m of memberRows) {
        if (!m || typeof m.user_id !== "string") continue;
        const grants = grantsByUser.get(m.user_id) ?? [];
        if (m.status !== "active") {
          await db.prepare(
            `UPDATE community_memberships SET tier = 'standard', tier_expires_at = NULL,
               pending_tier = NULL, pending_duration_days = NULL, pending_starts_at = NULL,
               pending_price_idr = NULL, plan_price_idr = NULL, plan_duration_days = NULL
             WHERE community_id = ? AND user_id = ?`,
          ).bind(COMMUNITY_ID, m.user_id).run();
          continue;
        }
        // Paid membership with no grant rows (defensive): keep its plan.
        const keepExisting = !grants.length && (m.tier === "premium" || m.tier === "vip")
          && (m.tier_expires_at === null
            || new Date(m.tier_expires_at).getTime() + 3 * 86400000 > now.getTime());
        const plan = keepExisting
          ? { tier: m.tier, expires_at: m.tier_expires_at, pending_tier: null,
              pending_duration_days: null, pending_starts_at: null, pending_price_idr: null,
              price_idr: null, duration_days: null, credit_days: 0 }
          : migrateStackedGrants(grants, offers, now);
        await db.prepare(
          `UPDATE community_memberships SET tier = ?, tier_expires_at = ?,
             pending_tier = ?, pending_duration_days = ?, pending_starts_at = ?,
             pending_price_idr = ?, plan_price_idr = ?, plan_duration_days = ?
           WHERE community_id = ? AND user_id = ?`,
        ).bind(plan.tier, plan.expires_at, plan.pending_tier, plan.pending_duration_days,
          plan.pending_starts_at, plan.pending_price_idr, plan.price_idr, plan.duration_days,
          COMMUNITY_ID, m.user_id).run();
        if (plan.tier !== "standard") {
          await db.prepare(
            `INSERT OR IGNORE INTO community_entitlement_grants
               (id, community_id, user_id, tier, duration_days, expires_at, source, source_ref, actor, created_at, amount_idr, credit_days)
             VALUES (?, ?, ?, ?, ?, ?, 'migration-one-plan', ?, 'migration', ?, ?, ?)`,
          ).bind(`one-plan:${COMMUNITY_ID}:${m.user_id}`, COMMUNITY_ID, m.user_id, plan.tier,
            plan.duration_days, plan.expires_at, `one-plan:${COMMUNITY_ID}:${m.user_id}`,
            now.toISOString(), plan.price_idr, plan.credit_days).run();
        }
      }
    }
    // v18 moderation loop: report weight/resolution, hold reasons on
    // content, ban tombstones that survive membership removal so a
    // banned/removed staff account cannot silently re-ensure itself.
    await addColumn("community_reports", "weight", "weight INTEGER NOT NULL DEFAULT 1");
    await addColumn("community_reports", "resolved_by", "resolved_by TEXT");
    await addColumn("community_reports", "resolved_at", "resolved_at TEXT");
    await addColumn("community_reports", "resolution", "resolution TEXT");
    await addColumn("community_posts", "hold_reason", "hold_reason TEXT NOT NULL DEFAULT ''");
    await addColumn("community_comments", "hold_reason", "hold_reason TEXT NOT NULL DEFAULT ''");
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_bans (
         community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         kind TEXT NOT NULL DEFAULT 'ban', banned_by TEXT NOT NULL DEFAULT '',
         reason TEXT NOT NULL DEFAULT '', hide_content INTEGER NOT NULL DEFAULT 0,
         created_at TEXT NOT NULL, PRIMARY KEY (community_id, user_id))`,
      "CREATE INDEX IF NOT EXISTS idx_community_reports_target ON community_reports (community_id, target_type, target_id, status)",
    ]) await db.prepare(statement).run();
    // v19 trust & new-member gate: owner posting gate, raid mode,
    // per-category slowmode, gradual trust counter.
    await addColumn("community", "posting_gate", "posting_gate TEXT NOT NULL DEFAULT 'first-post'");
    await addColumn("community", "raid_mode", "raid_mode INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_categories", "slowmode_seconds", "slowmode_seconds INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_memberships", "approved_count", "approved_count INTEGER NOT NULL DEFAULT 0");
    for (const statement of [
      // Backfill gate from legacy settings once (only rows still default
      // AND legacy says otherwise is indistinguishable, so derive always
      // on first v19 run: this block runs once per version bump).
      `UPDATE community SET posting_gate = CASE
         WHEN post_min_level >= 3 THEN 'level3'
         WHEN post_min_level = 2 THEN 'level2'
         WHEN moderation_default = 'none' THEN 'off'
         ELSE 'first-post' END`,
      // Existing trusted members keep trust; seed counter from history.
      `UPDATE community_memberships SET approved_count = CASE WHEN trusted = 1 THEN 3
         ELSE MIN(2, (SELECT COUNT(*) FROM community_posts p
           WHERE p.community_id = community_memberships.community_id
             AND p.author_id = community_memberships.user_id AND p.status = 'published')
         + (SELECT COUNT(*) FROM community_comments c
           WHERE c.community_id = community_memberships.community_id
             AND c.author_id = community_memberships.user_id AND c.status = 'published')) END`,
    ]) await db.prepare(statement).run();
    // v20 control map: watched words are an owner business control.
    await addColumn("community", "watched_words", "watched_words TEXT NOT NULL DEFAULT ''");
    // v21 perf: feed/category/comment/rail query indexes.
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_posts_feed2 ON community_posts (community_id, status, deleted_at, pinned DESC, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_posts_category ON community_posts (category_id, status, deleted_at, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_comments_feed ON community_comments (post_id, status, deleted_at, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_memberships_rail ON community_memberships (community_id, status, joined_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_categories_slug ON community_categories (community_id, slug)",
    ]) await db.prepare(statement).run();
    // v22 admin team & audit: granular moderators (global or per
    // category), warn/mute/timeout sanctions, audit reason, timed bans.
    await addColumn("community_admin_log", "reason", "reason TEXT NOT NULL DEFAULT ''");
    await addColumn("community_bans", "expires_at", "expires_at TEXT");
    await addColumn("community_bans", "reason", "reason TEXT NOT NULL DEFAULT ''");
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_moderators (
         community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         category_id TEXT NOT NULL DEFAULT '',
         assigned_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
         PRIMARY KEY (community_id, user_id, category_id))`,
      `CREATE TABLE IF NOT EXISTS community_member_sanctions (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         kind TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
         actor TEXT NOT NULL DEFAULT '', expires_at TEXT,
         revoked_at TEXT, revoked_by TEXT NOT NULL DEFAULT '',
         created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_community_moderators_user ON community_moderators (community_id, user_id)",
      "CREATE INDEX IF NOT EXISTS idx_community_sanctions_user ON community_member_sanctions (community_id, user_id, kind, expires_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_admin_log_time ON community_admin_log (community_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_posts_hidden ON community_posts (community_id, status, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_comments_hidden ON community_comments (community_id, status, created_at DESC)",
    ]) await db.prepare(statement).run();
    // v23 Contract 4 hardening: AutoMod settings, duplicate fingerprints,
    // ban-evasion identity/review signals, comment+course FTS, search idx.
    await addColumn("community", "automod_enabled", "automod_enabled INTEGER NOT NULL DEFAULT 1");
    await addColumn("community", "automod_blocked_domains", "automod_blocked_domains TEXT NOT NULL DEFAULT ''");
    await addColumn("community", "automod_hold_shorteners", "automod_hold_shorteners INTEGER NOT NULL DEFAULT 1");
    await addColumn("community", "automod_mention_limit", "automod_mention_limit INTEGER NOT NULL DEFAULT 5");
    await addColumn("community_posts", "content_fingerprint", "content_fingerprint TEXT");
    await addColumn("community_comments", "content_fingerprint", "content_fingerprint TEXT");
    await addColumn("community_memberships", "evasion_review", "evasion_review INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_bans", "email_hash", "email_hash TEXT NOT NULL DEFAULT ''");
    await addColumn("community_bans", "ip_hash", "ip_hash TEXT NOT NULL DEFAULT ''");
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_identity_signals (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         email_hash TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL DEFAULT '',
         kind TEXT NOT NULL DEFAULT 'join', created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS community_review_signals (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL, user_id TEXT NOT NULL,
         signal_type TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
         status TEXT NOT NULL DEFAULT 'open', resolved_by TEXT, resolved_at TEXT,
         created_at TEXT NOT NULL)`,
    ]) await db.prepare(statement).run();
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_identity_ip_time ON community_identity_signals (community_id, ip_hash, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_identity_user_time ON community_identity_signals (community_id, user_id, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_identity_email ON community_identity_signals (community_id, email_hash)",
      "CREATE INDEX IF NOT EXISTS idx_review_signals_open ON community_review_signals (community_id, status, created_at)",
      "CREATE INDEX IF NOT EXISTS idx_review_signals_user ON community_review_signals (community_id, user_id, status)",
      "CREATE INDEX IF NOT EXISTS idx_bans_email_hash ON community_bans (community_id, kind, email_hash)",
      "CREATE INDEX IF NOT EXISTS idx_bans_ip_hash ON community_bans (community_id, kind, ip_hash)",
      "CREATE INDEX IF NOT EXISTS idx_posts_fingerprint ON community_posts (community_id, content_fingerprint, created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_comments_fingerprint ON community_comments (community_id, content_fingerprint, created_at DESC)",
      // Search: member directory + course title lookups without full scans.
      "CREATE INDEX IF NOT EXISTS idx_profiles_display_name ON community_profiles (LOWER(display_name))",
      "CREATE INDEX IF NOT EXISTS idx_memberships_email_lower ON community_memberships (community_id, LOWER(email))",
      "CREATE INDEX IF NOT EXISTS idx_courses_search ON community_courses (community_id, status, sort_order)",
      // FTS5 for courses (posts FTS exists since v3). Standalone table
      // kept in sync by triggers; gates/status filter on base tables.
      // Comments FTS was never queried (audit §3.13): no longer created
      // here; v32 drops its sync triggers, v33 drops the orphan table.
      "CREATE VIRTUAL TABLE IF NOT EXISTS community_courses_fts USING fts5(course_id UNINDEXED, title, description)",
      `CREATE TRIGGER IF NOT EXISTS trg_courses_fts_insert AFTER INSERT ON community_courses BEGIN
         INSERT INTO community_courses_fts (course_id, title, description) VALUES (new.id, new.title, new.description); END`,
      `CREATE TRIGGER IF NOT EXISTS trg_courses_fts_update AFTER UPDATE OF title, description ON community_courses BEGIN
         DELETE FROM community_courses_fts WHERE course_id = old.id;
         INSERT INTO community_courses_fts (course_id, title, description) VALUES (new.id, new.title, new.description); END`,
      `CREATE TRIGGER IF NOT EXISTS trg_courses_fts_delete AFTER DELETE ON community_courses BEGIN
         DELETE FROM community_courses_fts WHERE course_id = old.id; END`,
    ]) await db.prepare(statement).run();
    for (const [fts, backfill] of [
      ["community_courses_fts", "INSERT INTO community_courses_fts (course_id, title, description) SELECT id, title, description FROM community_courses"],
      // Heal posts FTS if it ever drifted empty while posts exist.
      ["community_posts_fts", "INSERT INTO community_posts_fts (post_id, title, body) SELECT id, title, body FROM community_posts"],
    ] as const) {
      const n = await db.prepare(`SELECT COUNT(*) AS n FROM ${fts}`).first<{ n: number }>().catch(() => null);
      if ((n?.n ?? 0) === 0) await db.prepare(backfill).run().catch(() => {});
    }
    // v24 denormalized counts (option 1, no new services): stored
    // like/comment counts + last_comment_at maintained by triggers so
    // EVERY write path (toggle, moderation hide/restore, ban sweep,
    // delete) stays consistent without app-level bookkeeping. Points
    // already live in memberships.points_total; reconcile it here.
    await addColumn("community_posts", "like_count", "like_count INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_posts", "comment_count", "comment_count INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_posts", "last_comment_at", "last_comment_at TEXT");
    await addColumn("community_comments", "like_count", "like_count INTEGER NOT NULL DEFAULT 0");
    // Membership activity counts: deleted_at IS NULL, any status —
    // exactly the directory/memberDetail definition today.
    await addColumn("community_memberships", "post_count", "post_count INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_memberships", "comment_count", "comment_count INTEGER NOT NULL DEFAULT 0");
    for (const statement of [
      `UPDATE community_posts SET
         like_count = (SELECT COUNT(*) FROM community_likes l WHERE l.target_type='post' AND l.target_id=community_posts.id),
         comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id=community_posts.id AND cm.status='published' AND cm.deleted_at IS NULL),
         last_comment_at = (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id=community_posts.id AND cm.status='published' AND cm.deleted_at IS NULL)`,
      `UPDATE community_comments SET like_count = (SELECT COUNT(*) FROM community_likes l WHERE l.target_type='comment' AND l.target_id=community_comments.id)`,
      `UPDATE community_memberships SET points_total = COALESCE((SELECT SUM(points) FROM community_point_events pe WHERE pe.community_id=community_memberships.community_id AND pe.user_id=community_memberships.user_id),0),
         post_count = (SELECT COUNT(*) FROM community_posts p WHERE p.community_id=community_memberships.community_id AND p.author_id=community_memberships.user_id AND p.deleted_at IS NULL),
         comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.community_id=community_memberships.community_id AND cm.author_id=community_memberships.user_id AND cm.deleted_at IS NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_memberships_points ON community_memberships (community_id, status, points_total DESC, joined_at ASC)",
      "CREATE INDEX IF NOT EXISTS idx_posts_top ON community_posts (community_id, status, deleted_at, like_count DESC, comment_count DESC, created_at DESC)",
      // Likes -> stored count on the target row.
      `CREATE TRIGGER IF NOT EXISTS trg_likes_count_insert AFTER INSERT ON community_likes BEGIN
         UPDATE community_posts SET like_count = like_count + 1 WHERE id = NEW.target_id AND NEW.target_type='post';
         UPDATE community_comments SET like_count = like_count + 1 WHERE id = NEW.target_id AND NEW.target_type='comment';
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_likes_count_delete AFTER DELETE ON community_likes BEGIN
         UPDATE community_posts SET like_count = MAX(0, like_count - 1) WHERE id = OLD.target_id AND OLD.target_type='post';
         UPDATE community_comments SET like_count = MAX(0, like_count - 1) WHERE id = OLD.target_id AND OLD.target_type='comment';
       END`,
      // Comments -> post comment_count/last_comment_at. Recompute from
      // the post's own indexed comments: one post, never a table scan,
      // and correct for insert/hide/restore/delete/edit-status alike.
      `CREATE TRIGGER IF NOT EXISTS trg_comments_count_insert AFTER INSERT ON community_comments BEGIN
         UPDATE community_posts SET
           comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id=NEW.post_id AND cm.status='published' AND cm.deleted_at IS NULL),
           last_comment_at = (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id=NEW.post_id AND cm.status='published' AND cm.deleted_at IS NULL)
         WHERE id = NEW.post_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_comments_count_update AFTER UPDATE OF status, deleted_at, post_id ON community_comments BEGIN
         UPDATE community_posts SET
           comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id=OLD.post_id AND cm.status='published' AND cm.deleted_at IS NULL),
           last_comment_at = (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id=OLD.post_id AND cm.status='published' AND cm.deleted_at IS NULL)
         WHERE id = OLD.post_id;
         UPDATE community_posts SET
           comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id=NEW.post_id AND cm.status='published' AND cm.deleted_at IS NULL),
           last_comment_at = (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id=NEW.post_id AND cm.status='published' AND cm.deleted_at IS NULL)
         WHERE id = NEW.post_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_comments_count_delete AFTER DELETE ON community_comments BEGIN
         UPDATE community_posts SET
           comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.post_id=OLD.post_id AND cm.status='published' AND cm.deleted_at IS NULL),
           last_comment_at = (SELECT MAX(cm.created_at) FROM community_comments cm WHERE cm.post_id=OLD.post_id AND cm.status='published' AND cm.deleted_at IS NULL)
         WHERE id = OLD.post_id;
       END`,
      // Membership activity counts + rejoin heal: remove deletes the
      // membership row while content/events survive, so a fresh row
      // recomputes its totals from source on insert.
      `CREATE TRIGGER IF NOT EXISTS trg_posts_member_count_insert AFTER INSERT ON community_posts
       WHEN NEW.deleted_at IS NULL BEGIN
         UPDATE community_memberships SET post_count = post_count + 1
         WHERE community_id = NEW.community_id AND user_id = NEW.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_posts_member_count_update AFTER UPDATE OF deleted_at ON community_posts
       WHEN (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL) BEGIN
         UPDATE community_memberships SET post_count = MAX(0, post_count + CASE WHEN NEW.deleted_at IS NULL THEN 1 ELSE -1 END)
         WHERE community_id = NEW.community_id AND user_id = NEW.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_posts_member_count_delete AFTER DELETE ON community_posts
       WHEN OLD.deleted_at IS NULL BEGIN
         UPDATE community_memberships SET post_count = MAX(0, post_count - 1)
         WHERE community_id = OLD.community_id AND user_id = OLD.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_comments_member_count_insert AFTER INSERT ON community_comments
       WHEN NEW.deleted_at IS NULL BEGIN
         UPDATE community_memberships SET comment_count = comment_count + 1
         WHERE community_id = NEW.community_id AND user_id = NEW.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_comments_member_count_update AFTER UPDATE OF deleted_at ON community_comments
       WHEN (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL) BEGIN
         UPDATE community_memberships SET comment_count = MAX(0, comment_count + CASE WHEN NEW.deleted_at IS NULL THEN 1 ELSE -1 END)
         WHERE community_id = NEW.community_id AND user_id = NEW.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_comments_member_count_delete AFTER DELETE ON community_comments
       WHEN OLD.deleted_at IS NULL BEGIN
         UPDATE community_memberships SET comment_count = MAX(0, comment_count - 1)
         WHERE community_id = OLD.community_id AND user_id = OLD.author_id;
       END`,
      `CREATE TRIGGER IF NOT EXISTS trg_membership_heal_insert AFTER INSERT ON community_memberships BEGIN
         UPDATE community_memberships SET
           points_total = COALESCE((SELECT SUM(points) FROM community_point_events pe WHERE pe.community_id=NEW.community_id AND pe.user_id=NEW.user_id),0),
           post_count = (SELECT COUNT(*) FROM community_posts p WHERE p.community_id=NEW.community_id AND p.author_id=NEW.user_id AND p.deleted_at IS NULL),
           comment_count = (SELECT COUNT(*) FROM community_comments cm WHERE cm.community_id=NEW.community_id AND cm.author_id=NEW.user_id AND cm.deleted_at IS NULL)
         WHERE community_id = NEW.community_id AND user_id = NEW.user_id;
       END`,
    ]) await db.prepare(statement).run();
    // v25 per-category email subscriptions (JSON slug list).
    await addColumn("community_notification_prefs", "category_subs", "category_subs TEXT NOT NULL DEFAULT '[]'");
    // v26 Stage 4 tier experience: daily post quota per tier
    // (0 = unlimited, existing communities unchanged) + event
    // participant capacity (NULL/0 = unlimited seats).
    await addColumn("community", "quota_standard", "quota_standard INTEGER NOT NULL DEFAULT 0");
    await addColumn("community", "quota_premium", "quota_premium INTEGER NOT NULL DEFAULT 0");
    await addColumn("community", "quota_vip", "quota_vip INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_events", "capacity", "capacity INTEGER");
    // v27 notifications-complete: split event/comment/level-up prefs
    // from announcements; admin alerts per type.
    for (const col of ["events", "comments", "level_up", "admin_reports", "admin_queue", "admin_payments", "admin_quests", "admin_system"])
      await addColumn("community_notification_prefs", col, `${col} INTEGER NOT NULL DEFAULT 1`);
    // v28 simple referral: one owner setting (reward days per paying
    // referral) + toggle; unique share code per member; one referred
    // person counts once, ever (UNIQUE referred_id).
    await addColumn("community", "referral_enabled", "referral_enabled INTEGER NOT NULL DEFAULT 1");
    await addColumn("community", "referral_reward_days", "referral_reward_days INTEGER NOT NULL DEFAULT 30");
    await addColumn("community_memberships", "referral_code", "referral_code TEXT");
    await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_referral_code ON community_memberships (community_id, referral_code) WHERE referral_code IS NOT NULL").run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS community_referrals (
      id TEXT PRIMARY KEY, community_id TEXT NOT NULL, referrer_id TEXT NOT NULL,
      referred_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      order_id TEXT, tier TEXT, reward_days INTEGER,
      created_at TEXT NOT NULL, rewarded_at TEXT,
      UNIQUE (community_id, referred_id))`).run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON community_referrals (community_id, referrer_id, status)").run();
    // v29 editor contract: Portable Text canonical beside plain projection.
    // v34 (D7): community description joins the same system.
    for (const [t,c] of [["community_posts","body_pt"],["community_comments","body_pt"],["community_reviews","body_pt"],["community_quest_submissions","body_pt"],["community_lessons","body_pt"],["community_courses","description_pt"],["community_events","description_pt"],["community_quests","description_pt"],["community","description_pt"]] as const)
      await addColumn(t, c, `${c} TEXT NOT NULL DEFAULT ''`);
    // E5/ED-42 backfill: legacy plain -> PT once (idempotent, empty
    // only), profile-downgraded + allowlist-validated before storage;
    // a row that still fails validation is left empty (legacy render
    // fallback) rather than storing invalid PT. Counts are verifiable
    // after the fact with verifyPortableBackfill (portable.ts).
    const backfill: [string, string, string, PortableProfile][] = [
      ["community_posts", "body", "body_pt", "member"],
      ["community_comments", "body", "body_pt", "member"],
      ["community_reviews", "body", "body_pt", "member"],
      ["community_quest_submissions", "body", "body_pt", "member"],
      ["community_courses", "description", "description_pt", "admin"],
      ["community_events", "description", "description_pt", "admin"],
      ["community_quests", "description", "description_pt", "admin"],
      ["community", "description", "description_pt", "admin"],
    ];
    for (const [t, src, dst, profile] of backfill) {
      const rows = (await db.prepare(`SELECT id, ${src} AS v FROM ${t} WHERE ${dst} = '' AND ${src} != '' LIMIT 5000`).all<{ id: string; v: string }>()).results ?? [];
      for (const r of rows) {
        const v = validatePortableText(
          downgradePortableToProfile(legacyTextToPortable(r.v), profile), profile);
        if (v.ok)
          await db.prepare(`UPDATE ${t} SET ${dst} = ? WHERE id = ?`).bind(JSON.stringify(v.value), r.id).run();
      }
    }
    // ED-32: lessons backfill PT from the legacy TipTap-JSON column
    // (their rich source, dropped at v33), falling back to plain body.
    {
      const hasBodyJson = await hasColumn("community_lessons", "body_json");
      const rows = (await db.prepare(
        hasBodyJson
          ? `SELECT id, body, body_json FROM community_lessons
             WHERE body_pt = '' AND (body_json != '' OR body != '') LIMIT 5000`
          : `SELECT id, body, '' AS body_json FROM community_lessons
             WHERE body_pt = '' AND body != '' LIMIT 5000`,
      ).all<{ id: string; body: string; body_json: string }>()).results ?? [];
      for (const r of rows) {
        let pt = null;
        if (r.body_json) {
          try {
            const v = validatePortableText(
              tiptapJsonToPortable(JSON.parse(r.body_json)), "lesson");
            if (v.ok) pt = v.value;
          } catch { /* plain fallback below */ }
        }
        if (!pt && r.body) {
          const v = validatePortableText(legacyTextToPortable(r.body), "lesson");
          if (v.ok) pt = v.value;
        }
        if (pt)
          await db.prepare("UPDATE community_lessons SET body_pt = ? WHERE id = ?")
            .bind(JSON.stringify(pt), r.id).run();
      }
    }
    // v30 MCP write tools (Stages 1-3): two-step confirmation tokens
    // for owner-sensitive actions (grant/revoke tier, ban/mute,
    // broadcast, plan offer). Token stored hashed, single-use, 10-min
    // expiry, bound to actor + action + payload hash. Distinct from
    // community_setting_confirmations (emailed visibility/join-mode
    // changes only), which cannot carry an arbitrary action payload.
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS community_mcp_confirmations (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL,
         actor_id TEXT NOT NULL, action TEXT NOT NULL,
         payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL,
         summary TEXT NOT NULL DEFAULT '',
         token_hash TEXT NOT NULL,
         expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL)`,
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_mcp_confirmations_token ON community_mcp_confirmations (community_id, token_hash)",
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_mcp_confirmations_actor ON community_mcp_confirmations (community_id, actor_id, expires_at)",
    ).run();
    // v31 benefit system: owner-selected hidden benefit categories
    // per tier (JSON array). Manual benefit text stays in benefits.
    await addColumn("community_tiers", "benefit_hidden", "benefit_hidden TEXT NOT NULL DEFAULT '[]'");
    // v32 inconsistency cleanup (C4/C5): in-app notification dedupe
    // (stable key per retryable event, partial unique index so keyless
    // notifications always insert) + retire the never-queried comments
    // FTS sync triggers (orphan table dropped at v33).
    await addColumn("community_notifications", "dedupe_key", "dedupe_key TEXT");
    for (const statement of [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_community_notifications_dedupe
         ON community_notifications (community_id, user_id, dedupe_key)
         WHERE dedupe_key IS NOT NULL`,
      "DROP TRIGGER IF EXISTS trg_comments_fts_insert",
      "DROP TRIGGER IF EXISTS trg_comments_fts_update",
      "DROP TRIGGER IF EXISTS trg_comments_fts_delete",
    ]) await db.prepare(statement).run();
    // v33 D6 destructive retirement of mirror/dead columns. Order is
    // the safety contract: (1) backfill canonical columns from the
    // mirrors, (2) verify counts, (3) only then drop. Every step is
    // column-guarded so fresh databases (columns never created) and
    // retries after a partial run are both safe.
    {
      // (1a) Gate backfill: any row whose gate was never set inherits
      // the mirror's audience (premium/vip paid, else member) — the
      // exact fallback effectiveGate/gateForResource used pre-D6.
      for (const table of ["community_courses", "community_quests", "community_events"]) {
        if (await hasColumn(table, "required_tier")) {
          await db.prepare(
            `UPDATE ${table} SET gate_tier = CASE required_tier
               WHEN 'premium' THEN 'premium' WHEN 'vip' THEN 'vip' ELSE 'member' END
             WHERE gate_tier IS NULL`,
          ).run();
        }
      }
      // (1b) Legacy per-tier price -> lifetime offer (only where no
      // offer row exists yet; offers are canonical and win).
      if (await hasColumn("community_tiers", "price_idr")) {
        await db.prepare(
          `INSERT OR IGNORE INTO community_tier_offers (id, community_id, tier, duration_days, price_idr, active)
           SELECT community_id || ':' || slot || ':lifetime', community_id, slot, NULL, price_idr, active
           FROM community_tiers WHERE price_idr > 0 AND slot != 'standard'`,
        ).run();
      }
      // (1c) Lesson body_pt backfill, batched until no convertible
      // row remains (ED-32 above capped at 5000; this drains the rest
      // before the source column is dropped).
      if (await hasColumn("community_lessons", "body_json")) {
        for (;;) {
          const rows = (await db.prepare(
            `SELECT id, body, body_json FROM community_lessons
             WHERE body_pt = '' AND (body_json != '' OR body != '') LIMIT 500`,
          ).all<{ id: string; body: string; body_json: string }>()).results ?? [];
          if (!rows.length) break;
          let progressed = 0;
          for (const r of rows) {
            let pt = null;
            if (r.body_json) {
              try {
                const v = validatePortableText(
                  tiptapJsonToPortable(JSON.parse(r.body_json)), "lesson");
                if (v.ok) pt = v.value;
              } catch { /* plain fallback below */ }
            }
            if (!pt && r.body) {
              const v = validatePortableText(legacyTextToPortable(r.body), "lesson");
              if (v.ok) pt = v.value;
            }
            if (pt) {
              await db.prepare("UPDATE community_lessons SET body_pt = ? WHERE id = ?")
                .bind(JSON.stringify(pt), r.id).run();
              progressed++;
            }
          }
          // Rows left are unconvertible (invalid legacy JSON with no
          // plain body — already unrenderable pre-D6); stop rather
          // than loop forever.
          if (!progressed) break;
        }
      }
      // (2)+(3) Drop the orphan comments FTS (never queried) and the
      // mirror/dead columns. DROP COLUMN is guarded per column.
      for (const statement of [
        "DROP TRIGGER IF EXISTS trg_comments_fts_insert",
        "DROP TRIGGER IF EXISTS trg_comments_fts_update",
        "DROP TRIGGER IF EXISTS trg_comments_fts_delete",
        "DROP TABLE IF EXISTS community_comments_fts",
      ]) await db.prepare(statement).run();
      for (const [table, column] of [
        ["community_courses", "required_tier"],
        ["community_quests", "required_tier"],
        ["community_events", "required_tier"],
        ["community_lessons", "body_json"],
        ["community_tiers", "price_idr"],
      ] as const) {
        if (await hasColumn(table, column))
          await db.prepare(`ALTER TABLE ${table} DROP COLUMN ${column}`).run();
      }
    }
    // v35 (stages 4-6): stable unsubscribe token (plaintext beside its
    // hash; the token only flips email prefs, and stability means old
    // email links keep working), outbox claim stamp for stale-sending
    // reclaim, and grant idempotency scoped per member (the old unique
    // index let one member's source_ref block another member's grant).
    // Henry decision: price_label deleted fully — the one price
    // promise derives from sold ladder + offers (joinPricePromise).
    if (await hasColumn("community_tiers", "price_label"))
      await db.prepare("ALTER TABLE community_tiers DROP COLUMN price_label").run();
    await addColumn("community_notification_prefs", "unsubscribe_token", "unsubscribe_token TEXT");
    await addColumn("community_email_outbox", "claimed_at", "claimed_at TEXT");
    await db.prepare("DROP INDEX IF EXISTS idx_entitlement_grants_source_ref").run();
    await db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_entitlement_grants_source_ref
         ON community_entitlement_grants (community_id, user_id, source, source_ref)
         WHERE source_ref IS NOT NULL`,
    ).run();
    // v36 (A0 retention): indexes so the hourly prune sweeps seek
    // instead of scanning the tables they are shrinking.
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_outbox_sent ON community_email_outbox (status, sent_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_notifications_read ON community_notifications (read_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_admin_log_created ON community_admin_log (created_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_identity_created ON community_identity_signals (created_at)",
    ]) await db.prepare(statement).run();
    // v37 (Better Auth B2): community_auth_audit is the auth audit
    // log (actor = who caused it, person = whose identity it
    // touched). The old identity-link bridge table is NOT created
    // here anymore: databases that already have it keep it only
    // until v42 copies from it and drops it; a fresh database never
    // grows the bridge. Additive + idempotent like v35/v36.
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_auth_audit (
         id TEXT PRIMARY KEY,
         person_id TEXT,
         actor_person_id TEXT,
         event TEXT NOT NULL,
         detail TEXT NOT NULL DEFAULT '',
         created_at TEXT NOT NULL
       )`,
      "CREATE INDEX IF NOT EXISTS idx_community_auth_audit_created ON community_auth_audit (created_at)",
      "CREATE INDEX IF NOT EXISTS idx_community_auth_audit_person ON community_auth_audit (person_id, created_at)",
    ]) await db.prepare(statement).run();
    // v38 (Stage 5 MCP member door): personal MCP access tokens for
    // members the EmDash MCP host cannot authenticate (Better-Auth-
    // only members have no EmDash user for its OAuth/token auth).
    // Only the SHA-256 hash is stored; scope is read|write (the
    // handler capability table still decides member/moderator/
    // staff/owner per call); expiry + revocation are first-class.
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_mcp_tokens (
         id TEXT PRIMARY KEY, community_id TEXT NOT NULL,
         person_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
         token_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
         expires_at TEXT NOT NULL, revoked_at TEXT,
         last_used_at TEXT, created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_mcp_tokens_person ON community_mcp_tokens (community_id, person_id, created_at)",
    ]) await db.prepare(statement).run();
    // v39 (Stage 8 slice 2, level opsi A): owner-editable level
    // titles/thresholds as JSON text on the community row. Additive;
    // empty = code defaults, so existing rows keep current behaviour.
    await addColumn("community", "level_config", "level_config TEXT NOT NULL DEFAULT ''");
    // v40: one human, one active membership. Duplicate active rows
    // for one email made the owner read Admin. Survivor: the
    // explicit owner row, else earliest joined. Losers become
    // 'merged' (not deleted); v41's partial unique index then
    // guards recurrence. Runs before v42 so the identity copy
    // below stamps exactly one active row per email.
    await db.prepare(`
      UPDATE community_memberships SET status = 'merged'
      WHERE status = 'active' AND email <> '' AND user_id NOT IN (
        SELECT user_id FROM (
          SELECT m.user_id, ROW_NUMBER() OVER (
            PARTITION BY m.community_id, lower(m.email)
            ORDER BY (m.user_id = c.owner_user_id) DESC, m.joined_at ASC) rn
          FROM community_memberships m JOIN community c ON c.id = m.community_id
          WHERE m.status = 'active' AND m.email <> '') WHERE rn = 1)
    `).run().catch(() => {});
    // v41 (Stage 9 slice 1 + slice 0 DDL): the hard guard v40
    // deferred. Dedupe above runs first; then the partial unique
    // index makes a second ACTIVE membership for one email
    // impossible at the database, not just unlikely in app code.
    // Partial on purpose: left/banned/merged/pending history and
    // rejoin stay legal, and email '' shadow rows (created when
    // the real email already owns an active row; the shadow is
    // merged into that row on verified-email claim) never
    // collide. lower(email)
    // so case variants are one email. NO .catch here: if a
    // duplicate somehow survives dedupe, index creation fails
    // LOUD and schema_version never stamps — a silent skip would
    // re-create the v40 soft guard while claiming the hard one.
    // Rollback is dropping this one index; merged rows are kept.
    // Slice 0: the old MCP approval table (per-action approval,
    // deleted in code by Contract H; zero references remain and
    // staging sqlite_master verified it absent 2026-12-18) is
    // dropped for databases that ran the old code. EmDash core's
    // _emdash_transfer_approvals is NOT ours and stays untouched.
    await db.prepare(
      "DROP TABLE IF EXISTS community_mcp_approval_requests",
    ).run();
    await db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_community_memberships_one_active_email
         ON community_memberships (community_id, lower(email))
         WHERE status = 'active' AND email <> ''`,
    ).run();
    // v42 (identity cleanup, Henry 2026-12-19, contract §4): two
    // doors fully separate. Community role lives on the membership;
    // the Better Auth account id stamps the membership it owns.
    // One-time copy from the old bridge, then the bridge table
    // dies. Order is binding and prove-before-drop: columns,
    // inventory (orphans, dangerous combos, owner), copy,
    // verification counts, unique index, drop, stamp LAST. No
    // silent catch anywhere in steps 2-5: any SQL failure or
    // nonzero verification count throws, schema_version does not
    // stamp, the bridge table survives for diagnosis, and the
    // next request retries from the same state (every write below
    // is idempotent: guarded columns, orphan insert only when no
    // membership exists, deterministic audit id, stamp-only-when-
    // null, raise-only role copy, IF NOT EXISTS index).
    // 1. Columns.
    await addColumn("community_memberships", "role", "role TEXT NOT NULL DEFAULT 'member'");
    await addColumn("community_memberships", "ba_user_id", "ba_user_id TEXT");
    const countRows = async (sql: string, ...binds: unknown[]): Promise<number> =>
      Number((await db.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0);
    // 2c/4. A named owner without an active membership stops the
    // migration before any drop (the anonymous-production-owner
    // shape). Owner NULL is the fresh-copy bootstrap state: the
    // first member to sign in claims it, so it passes.
    const assertOwnerHasActiveMembership = async (): Promise<void> => {
      const ownerRow = await db.prepare(
        "SELECT owner_user_id FROM community WHERE id = ?",
      ).bind(COMMUNITY_ID).first<{ owner_user_id: string | null }>();
      const ownerId = ownerRow?.owner_user_id;
      if (!ownerId) return;
      const active = await countRows(
        `SELECT COUNT(*) AS n FROM community_memberships
          WHERE community_id = ? AND user_id = ? AND status = 'active'`,
        COMMUNITY_ID, ownerId,
      );
      if (active === 0) {
        throw new Error(
          `v42 identity migration stopped before drop: owner ${ownerId} `
          + "has no active membership; bridge table kept, schema_version not stamped",
        );
      }
    };
    const hasLinks = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='community_identity_links'",
    ).first<{ name: string }>();
    if (hasLinks) {
      // 2. Inventory BEFORE copying. Read the bridge as it is;
      // nothing is assumed. The dangerous-combo verdict is taken
      // against the memberships that exist NOW, before orphan
      // creation below could launder a mismatch by minting a
      // membership carrying the Better Auth email.
      type BaLink = {
        person_id: string; provider_user_id: string;
        email_at_link: string | null; created_at: string | null;
      };
      const baLinks = ((await db.prepare(
        `SELECT person_id, provider_user_id, email_at_link, created_at
           FROM community_identity_links WHERE provider = 'better-auth'`,
      ).all<BaLink>()).results ?? [])
        .filter((l) => typeof l?.person_id === "string" && typeof l?.provider_user_id === "string");
      type StaffLink = {
        person_id: string; emdash_role: number; emdash_email: string | null;
      };
      // Live EmDash staff only. If the bridge exists but the
      // EmDash users table does not, this throws loud and the
      // migration stops with the bridge intact: staff rights are
      // never guessed from a missing source.
      const staffLinks = ((await db.prepare(
        `SELECT l.person_id AS person_id, u.role AS emdash_role, u.email AS emdash_email
           FROM community_identity_links l
           JOIN users u ON u.id = l.provider_user_id
          WHERE l.provider = 'emdash' AND ${staffRoleSql("u.role")}
            AND COALESCE(u.disabled, 0) = 0`,
      ).all<StaffLink>()).results ?? [])
        .filter((l) => typeof l?.person_id === "string");
      type LinkedMembership = { user_id: string; email: string };
      const linkedMemberships = ((await db.prepare(
        `SELECT m.user_id AS user_id, m.email AS email
           FROM community_memberships m
          WHERE m.community_id = ?
            AND m.user_id IN (SELECT person_id FROM community_identity_links)`,
      ).bind(COMMUNITY_ID).all<LinkedMembership>()).results ?? [])
        .filter((m) => typeof m?.user_id === "string");
      const membershipEmail = new Map(
        linkedMemberships.map((m) => [m.user_id, (m.email ?? "").trim().toLowerCase()]),
      );
      const norm = (v: string | null | undefined): string => (v ?? "").trim().toLowerCase();
      // 2b. Dangerous combo: EmDash staff link AND a Better Auth
      // link whose email matches NEITHER the membership email NOR
      // the EmDash user email (an empty link email matches
      // nothing). That person is not silently raised: role copy
      // below skips anyone recorded here, the audit row names the
      // person, and the owner raises them manually in Manage if
      // it really is them. The deterministic audit id makes a
      // retry record it once, and the record itself is the
      // exclusion, so a retry after a later failure still does
      // not copy the role.
      const dangerous = new Map<string, { detail: string }>();
      for (const staff of staffLinks) {
        for (const ba of baLinks.filter((l) => l.person_id === staff.person_id)) {
          const baEmail = norm(ba.email_at_link);
          const memberEmail = membershipEmail.get(staff.person_id) ?? "";
          const emdashEmail = norm(staff.emdash_email);
          if (baEmail !== "" && (baEmail === memberEmail || baEmail === emdashEmail)) continue;
          dangerous.set(staff.person_id, {
            detail: `emdash_role=${staff.emdash_role} ba_email=${baEmail || "(empty)"} `
              + `membership_email=${memberEmail || "(none)"} emdash_email=${emdashEmail || "(none)"}`,
          });
        }
      }
      // 2a. Orphans: a Better Auth link whose person has no
      // membership gets one, like auto-join. Real email unless
      // another active row already owns it (v41 index), in which
      // case an email '' shadow that verified-email claim merges
      // into the real row on first sign-in.
      for (const ba of baLinks) {
        if (membershipEmail.has(ba.person_id)) continue;
        const email = norm(ba.email_at_link);
        const emailTaken = email !== "" && await countRows(
          `SELECT COUNT(*) AS n FROM community_memberships
            WHERE community_id = ? AND status = 'active' AND lower(email) = ?`,
          COMMUNITY_ID, email,
        ) > 0;
        await db.prepare(
          `INSERT INTO community_memberships
             (id, community_id, user_id, email, status, joined_at)
           VALUES (?, ?, ?, ?, 'active', ?)`,
        ).bind(
          `${COMMUNITY_ID}:${ba.person_id}`, COMMUNITY_ID, ba.person_id,
          emailTaken ? "" : email,
          typeof ba.created_at === "string" && ba.created_at !== ""
            ? ba.created_at : new Date().toISOString(),
        ).run();
        membershipEmail.set(ba.person_id, emailTaken ? "" : email);
      }
      const orphansLeft = await countRows(
        `SELECT COUNT(*) AS n FROM community_identity_links l
          WHERE l.provider = 'better-auth' AND NOT EXISTS (
            SELECT 1 FROM community_memberships m
             WHERE m.community_id = ? AND m.user_id = l.person_id)`,
        COMMUNITY_ID,
      );
      if (orphansLeft !== 0) {
        throw new Error(
          `v42 identity migration stopped before drop: ${orphansLeft} `
          + "better-auth link(s) still have no membership; bridge table kept, "
          + "schema_version not stamped",
        );
      }
      for (const [personId, { detail }] of dangerous) {
        await db.prepare(
          `INSERT OR IGNORE INTO community_auth_audit
             (id, person_id, actor_person_id, event, detail, created_at)
           VALUES (?, ?, NULL, 'v42-role-not-copied', ?, ?)`,
        ).bind(
          `v42-role-not-copied:${personId}`, personId,
          detail.slice(0, 500), new Date().toISOString(),
        ).run();
      }
      // 2c. Owner check before copying anything.
      await assertOwnerHasActiveMembership();
      // 3. Copy. ba_user_id stamps the membership the link names
      // (never overwrites an existing stamp; a conflicting stamp
      // surfaces as an unrepresented link in step 4). Role copies
      // from the live EmDash role via the EmDash link, raise-only,
      // skipping the dangerous combos recorded above. Rows still
      // unstamped claim on first Better Auth sign-in by verified
      // email (identity.ts).
      await db.prepare(
        `UPDATE community_memberships SET ba_user_id = (
           SELECT l.provider_user_id FROM community_identity_links l
            WHERE l.provider = 'better-auth'
              AND l.person_id = community_memberships.user_id LIMIT 1)
          WHERE community_id = ? AND ba_user_id IS NULL AND EXISTS (
            SELECT 1 FROM community_identity_links l
             WHERE l.provider = 'better-auth'
               AND l.person_id = community_memberships.user_id)`,
      ).bind(COMMUNITY_ID).run();
      await db.prepare(
        `UPDATE community_memberships SET role = CASE
           WHEN role IN ('member', 'staff', 'editor') AND EXISTS (
             SELECT 1 FROM community_identity_links l
             JOIN users u ON u.id = l.provider_user_id
              WHERE l.provider = 'emdash'
                AND l.person_id = community_memberships.user_id
                AND ${adminRoleSql("u.role")} AND COALESCE(u.disabled, 0) = 0)
             THEN 'admin'
           WHEN role IN ('member', 'staff') AND EXISTS (
             SELECT 1 FROM community_identity_links l
             JOIN users u ON u.id = l.provider_user_id
              WHERE l.provider = 'emdash'
                AND l.person_id = community_memberships.user_id
                AND u.role >= ${EDITOR_ROLE} AND COALESCE(u.disabled, 0) = 0)
             THEN 'editor'
           WHEN role = 'member' AND EXISTS (
             SELECT 1 FROM community_identity_links l
             JOIN users u ON u.id = l.provider_user_id
              WHERE l.provider = 'emdash'
                AND l.person_id = community_memberships.user_id
                AND ${staffRoleSql("u.role")} AND COALESCE(u.disabled, 0) = 0)
             THEN 'staff'
           ELSE role END
          WHERE community_id = ? AND role IN ('member', 'staff', 'editor')
            AND NOT EXISTS (
              SELECT 1 FROM community_auth_audit a
               WHERE a.event = 'v42-role-not-copied'
                 AND a.person_id = community_memberships.user_id)`,
      ).bind(COMMUNITY_ID).run();
    }
    // 4. Verification counts after the copy, before the drop.
    // All must be zero; the owner check repeats here so the
    // no-bridge paths (fresh copy, legacy jump) are held to it
    // too. A nonzero count stops with the bridge still present.
    const baConflicts = await countRows(
      `SELECT COUNT(*) AS n FROM (
         SELECT ba_user_id FROM community_memberships
          WHERE community_id = ? AND status = 'active' AND ba_user_id IS NOT NULL
          GROUP BY ba_user_id HAVING COUNT(*) > 1)`,
      COMMUNITY_ID,
    );
    const unrepresented = hasLinks ? await countRows(
      `SELECT COUNT(*) AS n FROM community_identity_links l
        WHERE l.provider = 'better-auth' AND NOT EXISTS (
          SELECT 1 FROM community_memberships m
           WHERE m.community_id = ? AND m.ba_user_id = l.provider_user_id)`,
      COMMUNITY_ID,
    ) : 0;
    if (baConflicts !== 0 || unrepresented !== 0) {
      throw new Error(
        "v42 identity migration stopped before drop: "
        + `ba_user_id conflicts=${baConflicts} `
        + `unrepresented better-auth links=${unrepresented}; `
        + "bridge table kept, schema_version not stamped",
      );
    }
    await assertOwnerHasActiveMembership();
    // 5. Unique partial index BEFORE the drop, so an index
    // failure (e.g. one ba_user_id stamped on an active row and a
    // merged history row, which step 4 does not count) still
    // leaves the source table for diagnosis. The v41
    // one-active-email index stays alive beside it.
    await db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_community_memberships_ba_user
         ON community_memberships (community_id, ba_user_id)
         WHERE ba_user_id IS NOT NULL`,
    ).run();
    // 6. Drop the bridge, stamp last and only now.
    if (hasLinks) {
      await db.prepare("DROP TABLE IF EXISTS community_identity_links").run();
    }
    // v43 (Batch 1 kontrak notifikasi/email): the outbox columns
    // and drain-log table that used to be created at runtime by
    // ensureCommunityOutboxColumns (deleted) are schema-owned now.
    // Additive + guarded: existing DBs gain message_id/priority
    // (pending rows backfilled by the enqueue priority rule), the
    // drain-log table, and a drain index matching the engine query
    // order (scope, status, priority, scheduled, FIFO). Live outbox
    // rows are untouched and keep draining with the shared engine.
    await addColumn("community_email_outbox", "message_id", "message_id TEXT");
    await addColumn("community_email_outbox", "priority", "priority INTEGER");
    await db.prepare(
      `UPDATE community_email_outbox SET priority = CASE
         WHEN category = 'transactional' THEN 0
         WHEN category = 'admin_alerts' THEN 1
         WHEN kind IN ('announcement', 'category_post') THEN 3
         ELSE 2 END
       WHERE status = 'pending' AND priority IS NULL`,
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS community_email_drain_log (
         id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
         sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
         retried INTEGER NOT NULL DEFAULT 0, stale INTEGER NOT NULL DEFAULT 0)`,
    ).run();
    await db.prepare("DROP INDEX IF EXISTS idx_community_email_outbox_drain").run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_community_email_outbox_drain ON community_email_outbox (community_id, status, priority, scheduled_at, created_at)",
    ).run();
    // v44 (Batch 2 kontrak notifikasi/email): bell aggregation
    // columns + ONE prefs shape (daily_summary, announcements).
    // Mapping before drop, no silent reset: a member who turned
    // every social category (or the master switch) off keeps the
    // summary off; announcements=0 stays off; everyone else on.
    await addColumn("community_notifications", "group_key", "group_key TEXT");
    await addColumn("community_notifications", "actor_count", "actor_count INTEGER NOT NULL DEFAULT 1");
    await addColumn("community_notifications", "emailed_at", "emailed_at TEXT");
    await db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_community_notifications_group
         ON community_notifications (community_id, user_id, group_key)
         WHERE group_key IS NOT NULL AND read_at IS NULL`,
    ).run();
    await addColumn("community_notification_prefs", "daily_summary", "daily_summary INTEGER NOT NULL DEFAULT 1");
    if (await hasColumn("community_notification_prefs", "email_all")) {
      await db.prepare(
        `UPDATE community_notification_prefs SET daily_summary = CASE
           WHEN email_all = 0 THEN 0
           WHEN comments = 0 AND quests = 0 AND events = 0 AND level_up = 0 THEN 0
           ELSE 1 END`,
      ).run();
      await db.prepare(
        "UPDATE community_notification_prefs SET announcements = 0 WHERE email_all = 0",
      ).run();
    }
    for (const column of ["quests", "events", "comments", "level_up", "welcome",
      "admin_alerts", "admin_reports", "admin_queue", "admin_payments",
      "admin_quests", "admin_system", "email_all", "category_subs"]) {
      if (await hasColumn("community_notification_prefs", column))
        await db.prepare(`ALTER TABLE community_notification_prefs DROP COLUMN ${column}`).run();
    }
    // v45 (Batch 3 kontrak notifikasi/email): stopped-address list.
    // A permanently-invalid address lands here once and receives no
    // non-mandatory email again (mandatory money/security/invite and
    // a freshly requested active order still pass). Additive only.
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS community_email_stopped (
         email TEXT PRIMARY KEY, reason TEXT NOT NULL DEFAULT '',
         stopped_at TEXT NOT NULL)`,
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_community_notifications_summary ON community_notifications (community_id, read_at, emailed_at, created_at)",
    ).run();
    // v46 (mega D1, Henry trial drop): the trial system was deleted
    // in code (LT-14); its table + 3 community columns now drop too.
    // Guarded per column so fresh databases (never created above)
    // and pre-v46 databases converge; stamp stays last.
    await db.prepare("DROP TABLE IF EXISTS community_trial_claims").run();
    for (const column of ["trial_enabled", "trial_tier", "trial_days"]) {
      if (await hasColumn("community", column))
        await db.prepare(`ALTER TABLE community DROP COLUMN ${column}`).run();
    }
    // v48 (pagination phase 3): list indexes for the surfaces that
    // had none or a truncated tail. Every index ends in the unique
    // id tie-breaker the pagination ordering contract requires, so
    // equal sort_order/created_at rows cannot swap between pages.
    // - modules: per-course outline ORDER BY sort_order, created_at
    //   (no index at all before).
    // - categories: ORDER BY sort_order, label (only slug indexed).
    // - notifications: the all-list ORDER BY created_at DESC, id
    //   DESC; the old (user_id, read_at, created_at) index has
    //   read_at mid-key and cannot serve that order (kept: it
    //   still serves the unread filter).
    // - courses/lessons: existing indexes stopped at sort_order;
    //   the new ones add the created_at, id tail and replace them
    //   (old names dropped, they are strict prefixes).
    for (const statement of [
      "CREATE INDEX IF NOT EXISTS idx_community_modules_course ON community_modules (course_id, sort_order, created_at, id)",
      "CREATE INDEX IF NOT EXISTS idx_community_categories_list ON community_categories (community_id, sort_order, label, id)",
      "CREATE INDEX IF NOT EXISTS idx_community_notifications_list ON community_notifications (community_id, user_id, created_at DESC, id DESC)",
      "CREATE INDEX IF NOT EXISTS idx_community_courses_list ON community_courses (community_id, status, sort_order, created_at, id)",
      "CREATE INDEX IF NOT EXISTS idx_community_lessons_list ON community_lessons (course_id, sort_order, created_at, id)",
      "DROP INDEX IF EXISTS idx_courses_search",
      "DROP INDEX IF EXISTS idx_community_lessons_course",
    ]) await db.prepare(statement).run();
    // v51 (four-role model, Henry 2026-12-20): admin -> editor,
    // staff -> moderator. One-way rename of membership role values;
    // owner stays community.owner_user_id. Idempotent.
    await db.prepare(
      "UPDATE community_memberships SET role = 'editor' WHERE role = 'admin'",
    ).run();
    await db.prepare(
      "UPDATE community_memberships SET role = 'moderator' WHERE role = 'staff'",
    ).run();
    // v52 (phase B taxonomy/Bloom): ONE taxonomy table gains kind
    // (feed default for every existing row); course/quest topics are
    // assignments into that same table, never a second taxonomy.
    // Bloom/outcome/prerequisite/related/sort are additive columns;
    // Bloom is a framework label, never a gate. All guarded.
    await addColumn("community_categories", "kind", "kind TEXT NOT NULL DEFAULT 'feed'");
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS community_category_assignments (
         community_id TEXT NOT NULL,
         category_id TEXT NOT NULL,
         target_kind TEXT NOT NULL,
         target_id TEXT NOT NULL,
         PRIMARY KEY (category_id, target_kind, target_id))`,
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_community_category_assignments_target ON community_category_assignments (community_id, target_kind, target_id, category_id)",
    ).run();
    await db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_community_categories_kind ON community_categories (community_id, kind, sort_order, label, id)",
    ).run();
    await addColumn("community_courses", "outcome", "outcome TEXT NOT NULL DEFAULT ''");
    await addColumn("community_courses", "prerequisite_course_id", "prerequisite_course_id TEXT");
    await addColumn("community_courses", "bloom", "bloom TEXT");
    await addColumn("community_lessons", "bloom", "bloom TEXT");
    await addColumn("community_quests", "sort_order", "sort_order INTEGER NOT NULL DEFAULT 0");
    await addColumn("community_quests", "related_course_id", "related_course_id TEXT");
    await addColumn("community_quests", "bloom", "bloom TEXT");
    // v53 (operator Fase 3): locked-lesson teaser control. Course
    // default first_paragraph (Medium-style, Henry 2026-12-25);
    // lesson NULL inherits the course. Additive, guarded.
    await addColumn("community_courses", "teaser_mode",
      "teaser_mode TEXT NOT NULL DEFAULT 'first_paragraph'");
    await addColumn("community_lessons", "teaser_mode", "teaser_mode TEXT");
    // Generic course topics seed ONLY on a fresh copy whose category
    // table was empty at boot; an upgrading database keeps a clean
    // empty taxonomy and deleted topics never resurrect.
    if (categoriesWereEmpty) {
      const topics: Array<[string, string]> = [
        ["fondasi", "Fondasi"], ["praktik", "Praktik"], ["studi-kasus", "Studi kasus"],
      ];
      await Promise.all(topics.map(([slug, label], i) =>
        db.prepare(
          "INSERT OR IGNORE INTO community_categories (id, community_id, slug, label, sort_order, kind) VALUES (?, ?, ?, ?, ?, 'course')",
        ).bind(`${COMMUNITY_ID}-topic-${slug}`, COMMUNITY_ID, slug, label, i + 1).run()));
    }
    // v54 (Tahap 1 recap): plan cadence + member recap prefs replace
    // the daily summary. Seed cadence only when the column is new, so
    // an owner change made before a retry is never reset. A member
    // who had the summary off keeps recap off; everyone else defaults
    // subscribed to every category (empty exclusion list).
    const recapCadenceNew = !(await hasColumn("community_tiers", "recap_cadence"));
    await addColumn("community_tiers", "recap_cadence",
      "recap_cadence TEXT NOT NULL DEFAULT 'none'");
    if (recapCadenceNew) {
      await db.prepare(
        `UPDATE community_tiers SET recap_cadence = CASE slot
           WHEN 'premium' THEN 'weekly' WHEN 'vip' THEN 'daily'
           ELSE 'none' END WHERE community_id = ?`,
      ).bind(COMMUNITY_ID).run();
    }
    await addColumn("community_notification_prefs", "recap_enabled",
      "recap_enabled INTEGER NOT NULL DEFAULT 1");
    await addColumn("community_notification_prefs", "recap_excluded_category_ids",
      "recap_excluded_category_ids TEXT NOT NULL DEFAULT '[]'");
    if (await hasColumn("community_notification_prefs", "daily_summary")) {
      await db.prepare(
        "UPDATE community_notification_prefs SET recap_enabled = 0 WHERE daily_summary = 0",
      ).run();
      await db.prepare(
        "ALTER TABLE community_notification_prefs DROP COLUMN daily_summary",
      ).run();
    }
    // Weekly recap schedule (Makassar): Monday (1) 07:00 by default;
    // the same hour is the daily recap hour. Owner-editable.
    await addColumn("community", "recap_weekly_day",
      "recap_weekly_day INTEGER NOT NULL DEFAULT 1");
    await addColumn("community", "recap_weekly_hour",
      "recap_weekly_hour INTEGER NOT NULL DEFAULT 7");
    // v55 (Fase 3A): avatar source marker. 'provider' (default for
    // every existing row) = Google/provider photo sync may refresh;
    // 'custom' = member/agent-chosen photo sync must never
    // overwrite. Additive, guarded; existing avatars keep working
    // as provider photos until the member chooses one.
    await addColumn("community_profiles", "avatar_source",
      "avatar_source TEXT NOT NULL DEFAULT 'provider'");
    // v56 (About gallery, contract 2026-12-29): JSON array of up to
    // 6 AboutMediaItem slides. Additive; empty default = not set,
    // About keeps showing cover_url as the single slide, so the
    // production banner survives untouched until the owner fills
    // the gallery in Manage.
    await addColumn("community", "about_media_json",
      "about_media_json TEXT NOT NULL DEFAULT ''");
    // v57 (Fase 2 container vertikal): aspect fakta embed lesson
    // header, ditangkap pintu parse, '' = landscape default jujur.
    await addColumn("community_lessons", "video_aspect",
      "video_aspect TEXT NOT NULL DEFAULT ''");
    // v58 (Manage Fase 3): complete entitlement event ledger.
    // Grants alone could not replay a refund honestly: schedule /
    // cancel / revoke left no ledger row, so replaying surviving
    // grants resurrected a cancelled pending plan and dropped a
    // scheduled Standard. One append-only event table, seq = total
    // order, records grant/schedule/cancel/refund/revoke with actor
    // + reason; refund replay walks it in seq order (rules.ts).
    // Existing grants backfill as grant events (idempotent id), so
    // history before v58 replays exactly as before; schedule/cancel
    // before v58 were never recorded and cannot be recovered.
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS community_entitlement_events (
         seq INTEGER PRIMARY KEY AUTOINCREMENT,
         id TEXT NOT NULL UNIQUE, community_id TEXT NOT NULL,
         user_id TEXT NOT NULL, kind TEXT NOT NULL,
         tier TEXT, duration_days REAL, amount_idr INTEGER,
         credit_days REAL, action TEXT,
         source TEXT NOT NULL DEFAULT '', source_ref TEXT,
         grant_id TEXT, actor TEXT NOT NULL DEFAULT '',
         reason TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
         created_at TEXT NOT NULL)`,
      "CREATE INDEX IF NOT EXISTS idx_entitlement_events_user ON community_entitlement_events (community_id, user_id, seq)",
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_entitlement_events_ref
         ON community_entitlement_events (community_id, user_id, kind, source, source_ref)
         WHERE source_ref IS NOT NULL AND kind IN ('grant', 'refund')`,
    ]) await db.prepare(statement).run();
    await db.prepare(
      `INSERT OR IGNORE INTO community_entitlement_events
         (id, community_id, user_id, kind, tier, duration_days,
          amount_idr, credit_days, source, source_ref, grant_id,
          actor, created_at)
       SELECT 'grant:' || id, community_id, user_id, 'grant', tier,
              duration_days, amount_idr, credit_days, source,
              source_ref, id, actor, created_at
         FROM community_entitlement_grants
        ORDER BY created_at ASC, id ASC`,
    ).run();
    await db.prepare(
      "INSERT INTO community_schema_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).bind(String(SCHEMA_VERSION)).run();
  })().catch((error) => {
    // Never cache a rejected promise: one transient DDL failure would
    // poison every community route for the isolate's lifetime.
    ready = null;
    throw error;
  });
  return ready;
}
