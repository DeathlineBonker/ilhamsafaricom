// v24 denormalized counts (real SQLite): triggers keep stored
// like/comment counts equal to the true COUNT on every transition,
// backfill heals pre-existing rows, points_total reconciles.
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import { __resetSchemaReadyForTests, ensureSchema, type D1DatabaseLike } from "../src/schema";

function d1(db: any): D1DatabaseLike {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => ({ meta: { changes: db.query(query).run(...binds).changes } }),
      };
      return stmt;
    },
  };
}

describe("v24 denormalized counts", () => {
  test("triggers + backfill keep stored counts exact", async () => {
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const now = "2026-12-15T00:00:00.000Z";
    raw.query(`INSERT INTO community_posts (id, community_id, author_id, title, body, status, created_at, updated_at)
      VALUES ('p1','sdq','a1','T','B','published',?,?)`).run(now, now);
    raw.query(`INSERT INTO community_comments (id, community_id, post_id, author_id, body, status, created_at)
      VALUES ('c1','sdq','p1','a2','hi','published','2026-12-15T01:00:00.000Z'),
             ('c2','sdq','p1','a2','yo','pending','2026-12-15T02:00:00.000Z')`).run();
    raw.query(`INSERT INTO community_likes (community_id, user_id, target_type, target_id, created_at)
      VALUES ('sdq','u1','post','p1',?),('sdq','u2','post','p1',?),('sdq','u1','comment','c1',?)`)
      .run(now, now, now);
    const post = () => raw.query("SELECT like_count, comment_count, last_comment_at FROM community_posts WHERE id='p1'").get() as any;
    expect(post()).toEqual({ like_count: 2, comment_count: 1, last_comment_at: "2026-12-15T01:00:00.000Z" });
    expect((raw.query("SELECT like_count FROM community_comments WHERE id='c1'").get() as any).like_count).toBe(1);

    // Approve pending, hide published, soft-delete, hard-delete, unlike.
    raw.query("UPDATE community_comments SET status='published' WHERE id='c2'").run();
    expect(post().comment_count).toBe(2);
    expect(post().last_comment_at).toBe("2026-12-15T02:00:00.000Z");
    raw.query("UPDATE community_comments SET status='hidden' WHERE id='c2'").run();
    expect(post()).toEqual({ like_count: 2, comment_count: 1, last_comment_at: "2026-12-15T01:00:00.000Z" });
    raw.query("UPDATE community_comments SET deleted_at=? WHERE id='c1'").run(now);
    expect(post().comment_count).toBe(0);
    expect(post().last_comment_at).toBeNull();
    raw.query("DELETE FROM community_likes WHERE user_id='u1' AND target_type='post'").run();
    expect(post().like_count).toBe(1);

    // Drift + rollback version: backfill heals counts and points_total.
    raw.query("UPDATE community_posts SET like_count=99, comment_count=99").run();
    raw.query(`INSERT INTO community_memberships (id, community_id, user_id, status, joined_at, points_total)
      VALUES ('sdq:a1','sdq','a1','active',?,999)`).run(now);
    raw.query(`INSERT INTO community_point_events (id, community_id, user_id, source, points, dedupe_key, created_at)
      VALUES ('e1','sdq','a1','like',3,'k1',?),('e2','sdq','a1','lesson',2,'k2',?)`).run(now, now);
    raw.query("UPDATE community_schema_meta SET value='23' WHERE key='schema_version'").run();
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    expect(post().like_count).toBe(1);
    expect(post().comment_count).toBe(0);
    const truth = (raw.query("SELECT COALESCE(SUM(points),0) AS n FROM community_point_events WHERE user_id='a1'").get() as any).n;
    expect((raw.query("SELECT points_total FROM community_memberships WHERE user_id='a1'").get() as any).points_total).toBe(truth);
    // Membership activity counts + remove/rejoin heal.
    const mem = () => raw.query("SELECT post_count, comment_count, points_total FROM community_memberships WHERE user_id='a1'").get() as any;
    expect(mem().post_count).toBe(1);
    raw.query("DELETE FROM community_memberships WHERE user_id='a1'").run();
    raw.query(`INSERT INTO community_memberships (id, community_id, user_id, status, joined_at)
      VALUES ('sdq:a1b','sdq','a1','active',?)`).run(now);
    expect(mem()).toEqual({ post_count: 1, comment_count: 0, points_total: truth });
    __resetSchemaReadyForTests();
  });
});
