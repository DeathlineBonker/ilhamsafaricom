// DDL + idempotent seeds for the plugin-owned community_* tables (data layer B).
// The store self-creates tables on first use, like the email-inbox store;
// there are no SQL migration files. Seeds use stable ids + INSERT OR IGNORE,
// so re-running never duplicates or overwrites admin edits.
import {
  DEFAULT_COMMUNITY_NAME,
  DEFAULT_TIER_ID,
  DEFAULT_TIER_NAME,
  SETTING_COMMUNITY_DESCRIPTION,
  SETTING_COMMUNITY_NAME,
  SETTING_VISIBILITY,
  TAB_SEEDS,
  VISIBILITY_PUBLIC,
} from "./constants";

export type D1Result<T = unknown> = { results?: T[]; success?: boolean; meta?: { changes?: number } };
export type D1Prepared = {
  bind(...values: unknown[]): D1Prepared;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
};
export type D1DatabaseLike = {
  prepare(query: string): D1Prepared;
  batch<T = unknown>(statements: D1Prepared[]): Promise<D1Result<T>[]>;
};

const DDL = [
  `CREATE TABLE IF NOT EXISTS community_tiers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    rank INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    price_label TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS community_tabs (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    min_tier_rank INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS community_memberships (
    user_id TEXT PRIMARY KEY,
    tier_id TEXT NOT NULL,
    level INTEGER NOT NULL DEFAULT 1,
    points INTEGER NOT NULL DEFAULT 0,
    trusted INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    joined_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS community_profiles (
    user_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS community_overrides (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    granted_by TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, target_type, target_id)
  )`,
  `CREATE TABLE IF NOT EXISTS community_invite_links (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    tier_id TEXT NOT NULL,
    email TEXT,
    max_uses INTEGER,
    used_count INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    expires_at INTEGER,
    created_by TEXT NOT NULL DEFAULT '',
    sent_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS community_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_community_memberships_tier ON community_memberships (tier_id)`,
  `CREATE INDEX IF NOT EXISTS idx_community_memberships_status ON community_memberships (status)`,
  `CREATE INDEX IF NOT EXISTS idx_community_overrides_user ON community_overrides (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_community_invites_code ON community_invite_links (code)`,
];

let ensureSchemaPromise: Promise<void> | null = null;

export function ensureSchema(db: D1DatabaseLike): Promise<void> {
  if (!ensureSchemaPromise) {
    ensureSchemaPromise = (async () => {
      const now = Date.now();
      const statements: D1Prepared[] = DDL.map((sql) => db.prepare(sql));
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO community_tiers
              (id, name, rank, description, price_label, is_default, active, created_at, updated_at)
             VALUES (?, ?, 0, '', '', 1, 1, ?, ?)`,
          )
          .bind(DEFAULT_TIER_ID, DEFAULT_TIER_NAME, now, now),
      );
      for (const tab of TAB_SEEDS) {
        statements.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO community_tabs
                (id, slug, label, sort_order, min_tier_rank, enabled)
               VALUES (?, ?, ?, ?, 0, 1)`,
            )
            .bind(tab.id, tab.slug, tab.label, tab.sortOrder),
        );
      }
      const settingSeeds: Array<[string, string]> = [
        [SETTING_VISIBILITY, VISIBILITY_PUBLIC],
        [SETTING_COMMUNITY_NAME, DEFAULT_COMMUNITY_NAME],
        [SETTING_COMMUNITY_DESCRIPTION, ""],
      ];
      for (const [key, value] of settingSeeds) {
        statements.push(
          db
            .prepare(`INSERT OR IGNORE INTO community_settings (key, value) VALUES (?, ?)`)
            .bind(key, value),
        );
      }
      await db.batch(statements);
    })().catch((error) => {
      // Let the next request retry instead of caching a failed setup forever.
      ensureSchemaPromise = null;
      throw error;
    });
  }
  return ensureSchemaPromise;
}
