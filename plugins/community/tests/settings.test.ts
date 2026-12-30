// @ts-ignore - bun:test types are supplied by Bun.
import { describe, expect, test } from "bun:test";
import {
  communityLinksJson, inviteUsable, parseAboutMedia,
  parseCommunityLinks, serializeAboutMedia, updateInputSchema,
} from "../src/rules";

describe("settings validation", () => {
  test("accepts visibility, join mode, moderation", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "", visibility: "private",
      join_mode: "invite", posting_gate: "level2",
    });
    expect(parsed.visibility).toBe("private");
  });
  test("accepts level gates 0-9, rejects out of range (Gate Stage 3)", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "",
      comment_min_level: 0, leaderboard_min_level: 9,
    });
    expect(parsed.leaderboard_min_level).toBe(9);

    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", comment_min_level: -1 })).toThrow();
  });
  test("recap schedule day/hour validated (Mon 07:00 default shape)", () => {
    const parsed = updateInputSchema.parse({
      name: "SDQ", description: "",
      recap_weekly_day: 1, recap_weekly_hour: 7,
    });
    expect(parsed.recap_weekly_day).toBe(1);
    expect(parsed.recap_weekly_hour).toBe(7);
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "",
      recap_weekly_day: 7 })).toThrow();
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "",
      recap_weekly_hour: 24 })).toThrow();
  });
  test("rejects unknown visibility", () => {
    expect(() => updateInputSchema.parse({ name: "SDQ", description: "", visibility: "secret" })).toThrow();
  });
});

describe("about gallery media (contract 2026-12-29)", () => {
  const image = { kind: "image", src: "/api/community/media/community/abc-123.webp" } as const;
  const video = { kind: "video", src: "/api/community/media/community/def-456.mp4" } as const;
  const embed = { kind: "embed", provider: "youtube", providerId: "dQw4w9WgXcQ" } as const;
  const parse = (about_media: unknown) =>
    updateInputSchema.parse({ name: "SDQ", description: "", about_media });

  test("accepts image, video and embed slides in order, max 6", () => {
    expect(parse([embed, image, video]).about_media)
      .toEqual([embed, image, video]);
    expect(parse(Array(6).fill(image)).about_media).toHaveLength(6);
    expect(() => parse(Array(7).fill(image))).toThrow();
    // Empty array clears the gallery (cover fallback); omitted
    // keeps the saved gallery.
    expect(parse([]).about_media).toEqual([]);
    expect(updateInputSchema.parse({ name: "SDQ", description: "" })
      .about_media).toBeUndefined();
  });

  test("rejects external media, wrong extensions, unknown embeds", () => {
    for (const bad of [
      [{ kind: "image", src: "https://cdn.example/cover.jpg" }],
      [{ kind: "image", src: "/api/community/media/community/x.gif" }],
      [{ kind: "image", src: "/api/community/media/community/x.mp4" }],
      [{ kind: "video", src: "https://cdn.example/clip.mp4" }],
      [{ kind: "video", src: "/api/community/media/community/x.mov" }],
      [{ kind: "embed", provider: "wistia", providerId: "abc12345" }],
      [{ kind: "embed", provider: "youtube", providerId: "x" }],
      [{ kind: "embed", provider: "youtube", providerId: "bad id!" }],
      [{ kind: "image", src: image.src, provider: "youtube" }],
      [{ kind: "audio", src: "/api/community/media/community/x.mp3" }],
    ]) expect(() => parse(bad), JSON.stringify(bad)).toThrow();
  });

  test("parseAboutMedia drops corrupt/foreign entries, caps at 6", () => {
    expect(parseAboutMedia("")).toEqual([]);
    expect(parseAboutMedia("not json")).toEqual([]);
    expect(parseAboutMedia(null)).toEqual([]);
    expect(parseAboutMedia(JSON.stringify([
      image,
      { kind: "image", src: "https://evil.example/x.png" },
      { kind: "embed", provider: "vimeo", providerId: "123456789", extra: 1 },
      "junk", null, { kind: "video" },
    ]))).toEqual([
      image,
      { kind: "embed", provider: "vimeo", providerId: "123456789" },
    ]);
    expect(parseAboutMedia(Array(9).fill(video))).toHaveLength(6);
  });

  test("serialize/parse round-trips canonically", () => {
    const items = [embed, image, video] as const;
    expect(parseAboutMedia(serializeAboutMedia([...items])))
      .toEqual([...items]);
    expect(serializeAboutMedia([])).toBe("[]");
  });
});

describe("community links (contract 2026-12-30)", () => {
  const parse = (links: unknown) =>
    updateInputSchema.parse({ name: "SDQ", description: "", links });

  test("legacy {label,url} items guess the platform from the hostname", () => {
    expect(parseCommunityLinks(JSON.stringify([
      { label: "Facebook", url: "https://www.facebook.com/ilhamsafaricom/" },
      { label: "Threads", url: "https://www.threads.net/@sdq.is" },
      { label: "Telegram Channel", url: "https://t.me/ilhamsafarichannel" },
      { label: "Pinterest", url: "https://www.pinterest.com/ilhamsafaricom" },
      { label: "Blog", url: "https://blog.example.com" },
    ]))).toEqual([
      { platform: "facebook", label: "Facebook", url: "https://www.facebook.com/ilhamsafaricom/" },
      { platform: "threads", label: "Threads", url: "https://www.threads.net/@sdq.is" },
      { platform: "telegram", label: "Telegram Channel", url: "https://t.me/ilhamsafarichannel" },
      { platform: "pinterest", label: "Pinterest", url: "https://www.pinterest.com/ilhamsafaricom" },
      { platform: "custom", label: "Blog", url: "https://blog.example.com" },
    ]);
  });

  test("stored platform wins; icon_url only survives on website/custom media paths", () => {
    const icon = "/api/community/media/community/is-123.png";
    expect(parseCommunityLinks(JSON.stringify([
      { platform: "website", label: "ilhamsafari.com", url: "https://ilhamsafari.com", icon_url: icon },
      { platform: "facebook", label: "FB", url: "https://facebook.com/x", icon_url: icon },
      { platform: "custom", label: "X", url: "https://x.example", icon_url: "https://evil.example/i.png" },
      { platform: "myspace", label: "Old", url: "https://myspace.example" },
      { label: "Bad", url: "javascript:alert(1)" },
    ]))).toEqual([
      { platform: "website", label: "ilhamsafari.com", url: "https://ilhamsafari.com", icon_url: icon },
      { platform: "facebook", label: "FB", url: "https://facebook.com/x" },
      { platform: "custom", label: "X", url: "https://x.example" },
      { platform: "custom", label: "Old", url: "https://myspace.example" },
    ]);
    // Canonical form round-trips (Manage/MCP change check door).
    const links = parseCommunityLinks(communityLinksJson([
      { label: "YouTube", url: "https://www.youtube.com/@x" },
    ]));
    expect(links).toEqual([
      { platform: "youtube", label: "YouTube", url: "https://www.youtube.com/@x" },
    ]);
    expect(parseCommunityLinks(Array.from({ length: 13 }, (_, i) => (
      { label: `L${i}`, url: "https://x.example" })))).toHaveLength(12);
  });

  test("schema: max 12, unknown platform and hotlinked logo rejected", () => {
    const nine = [
      { platform: "website", label: "ilhamsafari.com", url: "https://ilhamsafari.com", icon_url: "/api/community/media/community/is-123.png" },
      ...["facebook", "instagram", "threads", "linkedin", "pinterest", "youtube", "tiktok", "telegram"]
        .map((platform) => ({ platform, label: platform, url: `https://${platform}.example` })),
    ];
    expect(parse(nine).links).toHaveLength(9);
    expect(parse(Array(12).fill(nine[1])).links).toHaveLength(12);
    // Legacy items without platform stay valid saves.
    expect(parse([{ label: "Site", url: "https://x.example" }]).links)
      .toHaveLength(1);
    for (const bad of [
      Array(13).fill(nine[1]),
      [{ platform: "myspace", label: "Old", url: "https://x.example" }],
      [{ platform: "website", label: "Site", url: "https://x.example", icon_url: "https://cdn.example/logo.png" }],
      [{ platform: "website", label: "Site", url: "https://x.example", icon_url: "/brand/is-icon.png" }],
      [{ platform: "facebook", label: "FB", url: "https://facebook.com/x", icon_url: "/api/community/media/community/a.png" }],
      [{ label: "Site", url: "http://x.example" }],
    ]) expect(() => parse(bad), JSON.stringify(bad)).toThrow();
  });
});

describe("invite expiry", () => {
  const base = { status: "active", uses: 0, max_uses: 1, email: null };
  test("expired invite is unusable", () => {
    expect(inviteUsable({ ...base, expires_at: "2026-01-01T00:00:00Z" }, "a@b.c", new Date("2026-12-12"))).toBe(false);
  });
  test("future expiry is usable", () => {
    expect(inviteUsable({ ...base, expires_at: "2027-01-01T00:00:00Z" }, "a@b.c", new Date("2026-12-12"))).toBe(true);
  });
});

import { criticalChanges } from "../src/rules";
describe("critical settings guard", () => {
  test("only actual changes are critical", () => {
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "public" })).toEqual({});
    expect(criticalChanges({ visibility: "public", join_mode: "open" }, { visibility: "private", join_mode: "invite" }))
      .toEqual({ visibility: "private", join_mode: "invite" });
  });
});
