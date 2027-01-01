// THE one brand owner (Batch B, 2026-12-23): the community owner
// picks ONE brand color in Manage (stored in community.accent_color
// for data compatibility; empty = the system default below, which
// is also the reset value). Every surface that needs color —
// community shell, Manage, sign-in/join, pay, site/marketing,
// plugin-admin skin, and every email door — consumes the palette
// derived here. No surface derives its own variant, no second
// "highlight/accent" voice exists, and semantic status colors
// (success/warning/danger/info in tokens.css) are fixed by design:
// the owner customizes brand, never meaning.
//
// Derivation is computed, not assumed: the dark variant lightens
// the owner's color toward paper (a deep brand as text on dark
// measured 2.12:1 before this), on-brand text is whichever of
// paper/ink contrasts more, hover/soft/mark/focus follow the same
// two anchors. Validation (brandColorError) keeps the pick inside
// the band where every derived pair stays readable; Settings
// preview, save-time rules, and renderers all ask this module.

export const DEFAULT_BRAND_COLOR = "#3f5244"; // system default / reset
export const DEFAULT_BRAND_DARK = "#7c9282"; // its dark-mode pair
const PAPER = "#fbf9f5";
const INK = "#1c1a18";
const HEX6 = /^#[0-9a-fA-F]{6}$/;

/** Normalized owner pick, or "" for empty/invalid (= default). */
export function normalizeBrandColor(
  value: string | null | undefined,
): string {
  const raw = (value ?? "").trim().toLowerCase();
  return HEX6.test(raw) ? raw : "";
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [
    number, number, number,
  ];
}
function toHex(rgb: [number, number, number]): string {
  return "#" + rgb.map((v) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"),
  ).join("");
}
/** sRGB mix: pct of `hex`, the rest `other` (color-mix equivalent,
 *  computed here so email — which has no CSS vars — gets hex). */
export function mixBrand(hex: string, other: string, pct: number): string {
  const a = channels(hex), b = channels(other);
  return toHex(a.map((v, i) => (v * pct + b[i] * (100 - pct)) / 100) as [
    number, number, number,
  ]);
}
function luminance(hex: string): number {
  const rgb = channels(hex).map((v) => v / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
export function contrastRatio(hexA: string, hexB: string): number {
  const [hi, lo] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
/** Readable foreground on a brand background, computed. */
export function onBrandColor(brand: string): string {
  return contrastRatio(brand, "#ffffff") >= contrastRatio(brand, INK)
    ? "#ffffff" : INK;
}

/** A pick is usable when it reads on both paper and ink surfaces
 *  (>=3:1 each way): too pale vanishes on light, too deep on dark.
 *  The derived dark variant covers the rest. */
export function brandContrastOk(hex: string): boolean {
  if (!HEX6.test(hex)) return false;
  return contrastRatio(hex, "#ffffff") >= 3
    && contrastRatio(hex, "#000000") >= 3;
}
/** Human guard for Settings + save-time rules. "" = default, ok. */
export function brandColorError(value: string): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  if (!HEX6.test(raw))
    return "Use a 6-digit hex color like #3f5244, or leave it empty for the default.";
  if (contrastRatio(raw, "#ffffff") < 3)
    return "That color is too light — text and buttons in it would be hard to read. Pick a deeper shade.";
  if (contrastRatio(raw, "#000000") < 3)
    return "That color is too dark — it would disappear in dark mode. Pick a lighter shade.";
  return null;
}

export interface BrandPalette {
  /** Owner pick actually in force (default when empty/invalid). */
  brand: string;
  isDefault: boolean;
  light: { brand: string; hover: string; soft: string; onBrand: string; mark: string };
  dark: { brand: string; hover: string; soft: string; onBrand: string; mark: string };
  email: {
    accent: string; buttonText: string; eyebrow: string;
    bg: string; card: string; text: string; muted: string; border: string;
    darkBg: string; darkCard: string; darkText: string; darkMuted: string;
    darkBrand: string; darkBorder: string; darkLink: string;
  };
}

/** Owner color -> every derived role, light/dark/email, once. */
export function brandPalette(
  value: string | null | undefined,
): BrandPalette {
  const picked = normalizeBrandColor(value);
  const brand = picked || DEFAULT_BRAND_COLOR;
  // Default keeps its hand-tuned dark pair; a pick lightens toward
  // paper so it stays readable as text/buttons on dark surfaces.
  const brandDark = picked ? mixBrand(brand, PAPER, 45) : DEFAULT_BRAND_DARK;
  const emailAccent = brand;
  return {
    brand,
    isDefault: !picked,
    light: {
      brand,
      hover: mixBrand(brand, INK, 84),
      soft: mixBrand(brand, "#f4f0e8", 14),
      onBrand: onBrandColor(brand),
      mark: mixBrand(brand, PAPER, 26),
    },
    dark: {
      brand: brandDark,
      hover: mixBrand(brandDark, PAPER, 84),
      soft: mixBrand(brandDark, "#23221e", 18),
      onBrand: onBrandColor(brandDark),
      mark: mixBrand(brandDark, "#23221e", 38),
    },
    email: {
      accent: emailAccent,
      buttonText: onBrandColor(emailAccent),
      // Eyebrow sits on the card: brand as text only when readable.
      eyebrow: contrastRatio(emailAccent, PAPER) >= 4.5
        ? emailAccent : "#5e5953",
      bg: "#f4f0e8", card: PAPER, text: INK, muted: "#5e5953",
      border: "#e3ddd3",
      darkBg: "#171512", darkCard: "#221f1b", darkText: "#f0ebe2",
      darkMuted: "#b8b0a2", darkBrand: "#d8cfc0", darkBorder: "#3a352e",
      darkLink: mixBrand(brandDark, PAPER, 70),
    },
  };
}

/** Brand as CSS variables for a web surface root. Always emitted
 *  (default included) so every consumer renders the same system
 *  whether or not the owner picked a color — no surface falls
 *  back to a second voice. light-dark() carries both modes, so
 *  no theme stylesheet fights the inline value. Legacy token
 *  names (accent/highlight) alias the brand roles here and in
 *  tokens.css until their consumers migrate; they never carry a
 *  value of their own again. */
export function brandStyleVars(value: string | null | undefined): string {
  const p = brandPalette(value);
  const pair = (l: string, d: string) => `light-dark(${l},${d})`;
  return [
    `--color-brand:${pair(p.light.brand, p.dark.brand)}`,
    `--color-brand-strong:${pair(p.light.hover, p.dark.hover)}`,
    `--color-brand-hover:${pair(p.light.hover, p.dark.hover)}`,
    `--color-brand-soft:${pair(p.light.soft, p.dark.soft)}`,
    `--color-on-brand:${pair(p.light.onBrand, p.dark.onBrand)}`,
    `--color-brand-ring:color-mix(in srgb,var(--color-brand) 18%,transparent)`,
    `--color-accent:${pair(p.light.brand, p.dark.brand)}`,
    `--color-accent-soft:${pair(p.light.soft, p.dark.soft)}`,
    `--color-highlight:${pair(p.light.brand, p.dark.brand)}`,
    `--color-on-highlight:${pair(p.light.onBrand, p.dark.onBrand)}`,
    `--color-focus:${pair(p.light.brand, p.dark.brand)}`,
    `--color-mark:${pair(p.light.mark, p.dark.mark)}`,
    `--color-rank:${pair(p.light.brand, p.dark.brand)}`,
    `--color-link:${pair(p.light.brand, p.dark.brand)}`,
    `--color-points:${pair(p.light.brand, p.dark.brand)}`,
    `--color-liked:${pair(p.light.brand, p.dark.brand)}`,
  ].join(";");
}

// --- Brand media door (moved out of email-outbox, Batch B) ---
// Every surface that absolutizes a stored brand/SEO media value
// (community email, payment email, magic link, Mailketing test,
// OG/JSON-LD, web shells) calls these, never a local copy. A
// relative path absolutizes against the given origin, http
// upgrades to https (localhost stays http), anything else yields
// "" so callers render the monogram instead of a broken <img>.
export function absoluteBrandUrl(
  value: string | null | undefined, origin?: string | null,
): string {
  const raw = (value ?? "").trim();
  if (!raw || /[\s<>"'`\\]/.test(raw)) return "";
  if (/^https:\/\//i.test(raw)) return raw;
  if (/^http:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return raw;
    } catch { return ""; }
    return `https://${raw.slice(7)}`;
  }
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("/") && origin) {
    try {
      const u = new URL(origin);
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      return `${local ? u.protocol : "https:"}//${u.host}${raw}`;
    } catch { return ""; }
  }
  return "";
}
/** The one brand-media path shape: a file this system uploaded. */
export function brandMediaExt(value: string | null | undefined): string | null {
  const m = (value ?? "").trim()
    .match(/^\/api\/community\/media\/community\/[A-Za-z0-9-]+\.([a-z0-9]+)$/);
  return m ? m[1].toLowerCase() : null;
}
/** Renderable logo src: uploaded PNG/JPG only, else "" (monogram). */
export function brandLogoSrc(value: string | null | undefined): string {
  const ext = brandMediaExt(value);
  return ext === "png" || ext === "jpg" ? (value ?? "").trim() : "";
}
/** Monogram for a brand with no (or a broken) logo. */
export function brandInitials(name: string | null | undefined): string {
  const initials = (name ?? "").trim().split(/\s+/)
    .map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
  return initials || "?";
}
