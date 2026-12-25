# Analytics plugin

One owner for measurement and distribution. Payment owns money
facts, community owns product, `seo.ts` owns SEO.

## Owner setup (Manage > Settings > Analytics, owner only)

Fill only the providers you use. Empty = off: no script, no banner,
no analytics cookie. Secrets are write-only and stored encrypted.

- GA4: measurement ID + Measurement Protocol API secret.
- Meta: dataset ID + Conversions API token (+ test event code on staging).
- TikTok: pixel ID + Events API token (+ test event code on staging).
- Google Ads: conversion ID + label (browser conversion + enhanced).
- GTM: container ID. Mode is exclusive: Direct adapters OR GTM,
  never both (settings rejects the combination).
- Search Console / Bing verification values render as meta tags.

Staging isolation: GA4/Google Ads need staging IDs, Meta/TikTok
need test event codes, GTM stays off. Without them staging sends
nothing to third parties. First-party aggregate rollup always runs.

## Honest limits

- Platform numbers are smaller than ours: consent refusers are not
  counted by platforms. The Manage funnel is the truth.
- Meta/TikTok have no standard refund event; refunds show in
  first-party net revenue and GA4/Google Ads adjustments.
- Manual payment settling after the platform window (Meta 7 days)
  is sent with its true event time and may fall outside attribution.
- Hashed email is pseudonymous personal data, sent only with
  marketing consent at real conversion moments.
- Member/staff zones never load third-party pixels. First-party
  rollup is aggregate enum counts, small groups suppressed.
