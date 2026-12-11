// Slice 1 schema: the community parent plus its first two children.
// Later slices add their own tables; nothing is created before it is needed.
import { COMMUNITY_DESCRIPTION, COMMUNITY_ID, COMMUNITY_NAME, COMMUNITY_SLUG } from "./constants";

export type D1Prepared = {
  bind(...values: unknown[]): D1Prepared;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
};
export type D1DatabaseLike = { prepare(query: string): D1Prepared };

const DDL = [
  `CREATE TABLE IF NOT EXISTS community (
     id TEXT PRIMARY KEY,
     slug TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     visibility TEXT NOT NULL DEFAULT 'public',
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
     timezone TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL
   )`,
];

let ready: Promise<void> | null = null;

// Idempotent: safe on every request, runs the DDL once per Worker isolate.
export function ensureSchema(db: D1DatabaseLike): Promise<void> {
  ready ??= (async () => {
    for (const statement of DDL) await db.prepare(statement).run();
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT OR IGNORE INTO community (id, slug, name, description, visibility, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'public', ?, ?)`,
      )
      .bind(COMMUNITY_ID, COMMUNITY_SLUG, COMMUNITY_NAME, COMMUNITY_DESCRIPTION, now, now)
      .run();
  })();
  return ready;
}
