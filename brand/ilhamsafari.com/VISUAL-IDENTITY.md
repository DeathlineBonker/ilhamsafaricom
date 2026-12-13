# Ilham Safari — Visual Identity (authority)

One authority: this file wins for site/product surfaces. The Drive Master
Brand Bible is the index/archive; where it conflicts with this file on
tokens below, this file and `src/styles/theme.css` are current.
Refined 14 Dec 2026 (brand audit `brand-audit-2026-12-14.md`).

## Palette — Archival Warm Paper

| Token | Light | Dark | Use |
|---|---|---|---|
| paper / bg | `#FBF9F5` | `#181816` | background |
| linen / surface | `#F4F0E8` | `#23221E` | cards |
| soot / text | `#1C1A18` | `#EAE6DF` | text |
| graphite | `#5E5953` | `#B8B2A6` | secondary text |
| hairline | `#E3DDD3` | `#2E2C27` | borders |
| dried sage / brand | `#3F5244` | `#7C9282` | brand, links, primary |
| **ochre / highlight** | **`#B7791F`** | **`#C99A2B`** | **CTA fill, badge, highlight only** |

Highlight rules (owner decision 14 Dec 2026):
- One highlight only. CTA/badge/highlight, never a large background.
- Text on ochre is soot `#1C1A18` (4.77:1 on `#B7791F`).
- CSS tokens: `--color-highlight`, `--color-on-highlight` in
  `src/styles/theme.css`. No hardcoded CTA yellow (`#f5c518` removed).

## Color bans (amended 14 Dec 2026)

- Still banned: pure white `#FFFFFF`, pure black `#000000`, saturated
  orange/gold/terracotta, neon.
- Amended: desaturated archival ochre `#B7791F` / `#C99A2B` is allowed
  as the single highlight above. This replaces the blanket amber/gold ban
  for this token only.

## Typography (reality, 14 Dec 2026)

- Site body/UI: readable system/Inter stack. Display: Instrument Serif.
  Brand fonts (Cormorant Garamond) only where deliberately chosen for
  print/deck surfaces — never forced on the site (owner: unreadable).
- Mono: JetBrains Mono for kickers/code.
- No geometric sans as brand voice.

## Shape & voice

- Radius 4px (cards may use larger product radii), monogram `IS`.
- Voice: humble, calm, articulate, grounded, practical, teacherly.
- Anti-hype: no supercharge / revolutionize / elevate / seamless /
  next-gen / cutting-edge / 10x developer.

## Exports

- `branding.json` in this folder is the machine-readable token source.
- `assets/monogram-ochre.svg` regenerated from current tokens 14 Dec 2026.
- Older Drive exports (logo/favicon/social, Dark Warmth palette) are stale;
  regenerate from these tokens before reuse. Do not delete Drive originals
  without owner approval.
