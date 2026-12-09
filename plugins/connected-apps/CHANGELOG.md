# Changelog

## 0.3.6

- Includes the current Connected apps admin experience and the admin-only site API for listing,
  labeling, and revoking OAuth/MCP connections.
- Source implementation; owner deployment verification remains pending.

## 0.3.5 (2026-11-03, frontend hardening pass)

- Web Interface Guidelines pass: focus rings use `outline-offset: 2px`, and the page respects
  reduced-motion preferences.
- The revoke modal traps keyboard focus, closes on Escape, and returns focus to its opener.
- Status badges can wrap at narrow widths.

## 0.3.4

- Standardized shared admin controls and focus rings; improved empty states and modal focus handling.

## 0.3.3

- Added explicit color schemes to filters and label inputs for light and dark themes.

## 0.3.2

- Consolidated labels into one JSON map in `options`, written through the site API and core patch.
- Rename now uses the site API; revoke confirmations show the connection name and connect date.

## 0.3.1

- Accept base64url token-hash prefixes, including uppercase letters, hyphens, and underscores.

## 0.3.0

- Added connection names to OAuth approval and grouped bulk revoke by app name.

## 0.2.0

- Added saved labels, filters, status and permission details, responsive cards, and a confirmation dialog.

## 0.1.0

- Added admin listing and revoke actions for OAuth connections.
