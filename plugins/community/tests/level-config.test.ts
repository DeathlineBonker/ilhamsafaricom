// Stage 8 slice 2 (level opsi A) behavior: owner config is the one
// level source — default = pre-slice values, custom names/thresholds
// move titles, gates and distribution; invalid config is rejected;
// staff cannot change it (business field, canonical comparison).
// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
// @ts-ignore - bun:sqlite is supplied by Bun.
import { Database } from "bun:sqlite";
import {
  DEFAULT_LEVEL_CONFIG, actionLevelAllowed, levelForPoints,
  levelGateMessage, levelProgress, levelTitle, parseLevelConfig,
  pointsToLevel, updateInputSchema, validateLevelConfig,
} from "../src/rules";
import { businessSettingChanges } from "../src/admin-team";
import {
  SCHEMA_VERSION, __resetSchemaReadyForTests, ensureSchema,
  type D1DatabaseLike,
} from "../src/schema";
import { getLevelConfig } from "../src/store";
import { levelDistribution } from "../src/gamification";

const custom = {
  titles: ["Start", "Spark", "Draft", "Bookmark", "Chapter", "Index", "Volume", "Archive", "Canon"],
  thresholds: [0, 2, 20, 65, 155, 515, 2015, 8015, 33015],
};

describe("level config defaults + validation", () => {
  test("default is exactly the pre-slice hardcoded behaviour", () => {
    expect(DEFAULT_LEVEL_CONFIG.thresholds).toEqual([0, 5, 20, 65, 155, 515, 2015, 8015, 33015]);
    expect(DEFAULT_LEVEL_CONFIG.titles).toEqual(["Initiate","Promptsmith","Context Weaver","Agent Operator","Orchestrator","Systems Architect","Principal","Sovereign","Grand Architect"]);
    expect(parseLevelConfig("")).toEqual(DEFAULT_LEVEL_CONFIG);
    expect(parseLevelConfig(null)).toEqual(DEFAULT_LEVEL_CONFIG);
    expect(parseLevelConfig("{corrupt")).toEqual(DEFAULT_LEVEL_CONFIG);
    expect(parseLevelConfig('{"titles":[],"thresholds":[]}')).toEqual(DEFAULT_LEVEL_CONFIG);
  });
  test("valid custom config normalizes (trims names)", () => {
    const checked = validateLevelConfig({ ...custom, titles: custom.titles.map((t) => ` ${t} `) });
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.config.titles[1]).toBe("Spark");
  });
  test("rejects non-monotonic, empty name, Level 1 != 0, wrong counts", () => {
    const bad = (over: object) => validateLevelConfig({ ...custom, ...over });
    expect(bad({ thresholds: [0, 20, 20, 65, 155, 515, 2015, 8015, 33015] }).ok).toBe(false);
    expect(bad({ thresholds: [0, 30, 20, 65, 155, 515, 2015, 8015, 33015] }).ok).toBe(false);
    expect(bad({ titles: ["", ...custom.titles.slice(1)] }).ok).toBe(false);
    expect(bad({ titles: ["   ", ...custom.titles.slice(1)] }).ok).toBe(false);
    expect(bad({ thresholds: [1, ...custom.thresholds.slice(1)] }).ok).toBe(false);
    expect(bad({ titles: custom.titles.slice(0, 8) }).ok).toBe(false);
    expect(bad({ thresholds: [0, 2.5, 20, 65, 155, 515, 2015, 8015, 33015] }).ok).toBe(false);
    expect(bad({ titles: ["x".repeat(41), ...custom.titles.slice(1)] }).ok).toBe(false);
  });
  test("update input accepts custom, rejects invalid before any save", () => {
    const parsed = updateInputSchema.parse({ name: "SDQ", description: "", level_config: custom });
    expect(parsed.level_config?.titles[1]).toBe("Spark");
    expect(() => updateInputSchema.parse({
      name: "SDQ", description: "",
      level_config: { ...custom, thresholds: [0, 9, 3, 65, 155, 515, 2015, 8015, 33015] },
    })).toThrow(/higher than Level 2/);
    expect(() => updateInputSchema.parse({
      name: "SDQ", description: "",
      level_config: { ...custom, titles: ["", ...custom.titles.slice(1)] },
    })).toThrow(/cannot be empty/);
  });
});

describe("old template titles upgrade per position (Tahap 2)", () => {
  const oldTitles = ["Footnote","Margin","Draft","Bookmark","Chapter","Index","Volume","Archive","Canon"];
  test("stored old template reads as designed titles", () => {
    const old = { titles: oldTitles, thresholds: [0,5,20,65,155,515,2015,8015,33015] };
    expect(parseLevelConfig(JSON.stringify(old))).toEqual(DEFAULT_LEVEL_CONFIG);
  });
  test("mixed config: old words at their position upgrade, custom titles + thresholds kept", () => {
    // Owner renamed Levels 1-2 and moved two thresholds; the rest of
    // the row still carries old template words. Only those positions
    // upgrade — custom names and every threshold survive exactly.
    const mixed = {
      titles: ["Start", "Spark", ...oldTitles.slice(2)],
      thresholds: [0, 2, 20, 65, 155, 515, 2015, 8015, 99999],
    };
    const cfg = parseLevelConfig(JSON.stringify(mixed));
    expect(cfg.titles).toEqual(["Start", "Spark", ...DEFAULT_LEVEL_CONFIG.titles.slice(2)]);
    expect(cfg.thresholds).toEqual(mixed.thresholds);
    expect(cfg.titles).not.toContain("Draft");
    expect(cfg.titles).not.toContain("Footnote");
  });
  test("old word at a different position is a custom title, kept", () => {
    const moved = {
      titles: ["Draft", ...DEFAULT_LEVEL_CONFIG.titles.slice(1)],
      thresholds: [...DEFAULT_LEVEL_CONFIG.thresholds],
    };
    expect(parseLevelConfig(JSON.stringify(moved)).titles[0]).toBe("Draft");
    expect(parseLevelConfig(JSON.stringify(custom)).titles[1]).toBe("Spark");
  });
});

describe("custom config moves every derived answer", () => {
  const cfg = parseLevelConfig(JSON.stringify(custom));
  test("title, level, progress, gate message follow the config", () => {
    expect(levelTitle(2, cfg)).toBe("Spark");
    expect(levelTitle(2)).toBe("Promptsmith"); // default untouched
    // 3 points: Level 1 under defaults (needs 5), Level 2 under custom (needs 2).
    expect(levelForPoints(3)).toBe(1);
    expect(levelForPoints(3, cfg)).toBe(2);
    expect(levelProgress(3, cfg)).toMatchObject({ level: 2, title: "Spark", floor: 2, ceil: 20, toNext: 17 });
    expect(pointsToLevel(0, 2, cfg)).toBe(2);
    expect(levelGateMessage("post", 2, 1, cfg)).toBe("Reach Level 2 to post — 1 point to go.");
    // Gate: same member, same min level — config decides.
    expect(actionLevelAllowed(0, levelForPoints(3), 2)).toBe(false);
    expect(actionLevelAllowed(0, levelForPoints(3, cfg), 2)).toBe(true);
  });
});

describe("owner-only: business field with canonical comparison", () => {
  test("staff resending saved/default config is not a change; editing is", () => {
    // Stored empty (= defaults): resending defaults passes for staff.
    expect(businessSettingChanges(
      { level_config: "" }, { level_config: DEFAULT_LEVEL_CONFIG },
    )).toEqual([]);
    // Stored custom JSON: resending the same object passes.
    expect(businessSettingChanges(
      { level_config: JSON.stringify(custom) }, { level_config: custom },
    )).toEqual([]);
    // Any real edit is a business change -> owner-only rejection path.
    expect(businessSettingChanges(
      { level_config: "" }, { level_config: custom },
    )).toEqual(["level_config"]);
    expect(businessSettingChanges(
      { level_config: JSON.stringify(custom) }, { level_config: DEFAULT_LEVEL_CONFIG },
    )).toEqual(["level_config"]);
  });
});

function d1(db: any): D1DatabaseLike {
  return {
    prepare(query: string) {
      let binds: unknown[] = [];
      const stmt: any = {
        bind: (...v: unknown[]) => { binds = v; return stmt; },
        first: async () => db.query(query).get(...binds) ?? null,
        all: async () => ({ results: db.query(query).all(...binds) }),
        run: async () => {
          const r = db.query(query).run(...binds);
          return { meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}

describe("stored config drives distribution (schema v39)", () => {
  test("save threshold change -> getLevelConfig + distribution move", async () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(39);
    const raw = new Database(":memory:");
    const db = d1(raw);
    __resetSchemaReadyForTests();
    await ensureSchema(db);
    const cols = raw.query("PRAGMA table_info(community)").all() as { name: string }[];
    expect(cols.some((c) => c.name === "level_config")).toBe(true);
    const now = new Date().toISOString();
    const member = (id: string, points: number) => {
      raw.query(
        `INSERT INTO community_memberships (id, community_id, user_id, email, status, joined_at, points_total)
         VALUES (?, 'sdq', ?, '', 'active', ?, 0)`).run(`sdq:${id}`, id, now);
      raw.query("UPDATE community_memberships SET points_total = ? WHERE user_id = ?").run(points, id);
    };
    member("a", 0); member("b", 3); member("c", 3); member("d", 33015);
    // Defaults: 3 points is Level 1 (needs 5).
    expect(await getLevelConfig(db)).toEqual(DEFAULT_LEVEL_CONFIG);
    let dist = await levelDistribution(db);
    expect(dist[0]).toBe(75);
    expect(dist[1]).toBe(0);
    expect(dist[8]).toBe(25);
    // Owner saves custom config (Level 2 at 2 points, renamed).
    raw.query("UPDATE community SET level_config = ? WHERE id = 'sdq'")
      .run(JSON.stringify(custom));
    const cfg = await getLevelConfig(db);
    expect(cfg.titles[1]).toBe("Spark");
    expect(levelTitle(levelForPoints(3, cfg), cfg)).toBe("Spark");
    dist = await levelDistribution(db);
    expect(dist[0]).toBe(25);
    expect(dist[1]).toBe(50);
    expect(dist[8]).toBe(25);
    // Corrupt stored value falls back to defaults, never crashes.
    raw.query("UPDATE community SET level_config = '{broken' WHERE id = 'sdq'").run();
    expect(await getLevelConfig(db)).toEqual(DEFAULT_LEVEL_CONFIG);
    dist = await levelDistribution(db);
    expect(dist[0]).toBe(75);
  });
});
