# Manifest preflight staging — Fase 1 (2026-12-31)

Contract: `contract-nulis-in-demo-staging-sempurna-2026-12-31.md` Fase 1.
Sumber: D1 staging `ilhamsafaricom-staging` (sdq-dev.nulis.in) via Cloudflare,
SELECT read-only saja. Nol data diubah. Production tidak di-query.
Schema version: **57**.

## Inventory nyata

| Tabel | Baris |
|---|---|
| community | 1 |
| community_memberships | 21 |
| community_profiles | 21 |
| community_categories | 15 |
| community_posts | 48 |
| community_comments | 105 |
| community_likes | 185 |
| community_courses | 12 |
| community_modules | 28 |
| community_lessons | 55 |
| community_events | 5 |
| community_rsvps | 21 |
| community_quests | 5 |
| community_quest_submissions | 5 |
| community_point_events | 204 |
| community_notifications | 83 |
| community_tiers | 3 |
| community_tier_offers | 5 |
| community_entitlement_grants | 23 |
| community_progress | 4 |
| community_reviews | 0 |
| community_uploads | 13 |
| community_email_outbox | 61 |
| payment_orders | 12 |

- Memberships: editor active 2, moderator active 3, member active 14,
  member merged 2. **Tidak ada membership role `owner`.**
- Owner menurut `community.owner_user_id`: membership-nya role `editor`,
  tier `standard`, points 30, display name Muhammad Ilham Safari.
  Risiko Fase 3/4: screenshot Manage memakai sesi owner Henry; jangan ubah
  role owner di batch seed tanpa keputusan terpisah.
- Tier active: standard 10, premium 5, vip 4 (merged standard 2).
- Persona seed lama: 12 membership email `demoNN@demo.invalid`, semua member
  active, avatar kosong. Profil total 21, tanpa avatar 14.
- Penanda batch baru `demo31-*@demo.invalid`: 0. Belum ada tabrakan penanda.
- Posts: published 18, approved 18, hidden 12. Komentar: published 28,
  approved 77. Post/komentar `approved` lama kemungkinan tidak tampil di feed
  yang membaca `published`; Fase 3 harus menulis `published` dan tidak
  mengandalkan 18 post approved lama sebagai percakapan terlihat.
- Payment orders: paid 6, expired 5, refunded 1.
- Email outbox: sent 53, stale 8, pending 0. Fase 3 tetap tidak seed outbox.
- Uploads: 13 objek tercatat, termasuk cover course 1–4, logo SDQ, dan
  artefak ZZ TEST 1–2px. Provenance cover lama tidak tercatat di manifest ini.
- Reviews: 0. Progress: 4. Quest submissions: 5. RSVP: 21.
- Branding: nama Self Dev Quest, tagline “Small wins, steady growth.”,
  logo dan cover terisi, links_json 9 link, accent `#1d4ed8` (biru, bukan
  sage), `about_media_json` kosong `[]`.
- Level config staging masih judul lama Footnote/Margin/Draft/Bookmark/
  Chapter/Index/Volume/Archive/Canon dengan threshold
  0/5/20/65/155/515/2015/8015/33015. Contract melarang mengubah level_config;
  screenshot leaderboard akan menunjukkan judul itu apa adanya.
- Points teratas: Fajar Nugroho 255, Nadia Rahma 236, Andi Wijaya 199 —
  semua persona seed lama VIP.

## Kategori (slug existing, jangan tabrak)

- `general-discussion` — General discussion (sort 1)
- `announcements` — Announcements (sort 2)
- `testing` — testing (sort 2)
- `wins` — Wins (sort 3)
- `ask-ilham` — Ask Ilham (sort 4)
- `introductions` — Introductions (sort 5)
- `weekly-check-ins` — Weekly Check-ins (sort 6)
- `resources-tools` — Resources & Tools (sort 8)
- `zz-test-fase-3` — ZZ TEST Fase 3 (sort 9)
- `perkenalan` — Perkenalan (sort 10)
- `diskusi-bisnis` — Diskusi Bisnis (sort 11)
- `konten-marketing` — Konten & Marketing (sort 12)
- `sistem-ai` — Sistem & AI (sort 13)
- `showcase` — Showcase (sort 14)
- `tanya-jawab` — Tanya Jawab (sort 15)

Catatan: ada kategori `testing` dan `zz-test-fase-3` yang terlihat seperti
artefak uji; Fase 3 tidak menghapusnya (di luar penanda), screenshot feed
harus memilih kategori bersih.

## Course existing

- Foundations — published
- ZZ Draft Course — draft
- ZZ Draft Check — draft
- Deep Focus — published
- Systems Builder — published
- ZZ TEST Personalization 2026-12-21 — published
- ZZ TEST Fase 3 Owner MCP — draft
- Mulai Sistem Digital untuk Bisnis — published
- Konten yang Menjual tanpa Iklan — published
- Otomatisasi Operasional dengan AI — published
- Kelas VIP: Bangun & Jual Produk Digital — published
- Demo Allplay — published

## Event existing

- ZZ TEST Locked Event — 2026-12-21T23:00:00.000Z — published
- ZZ TEST Fase 3 Event — 2026-12-27T02:00:00.000Z — draft
- Live Q&A: Sistem Digital untuk Bisnis Kecil — 2027-01-08T11:00:00.000Z — published
- Workshop Konten: Hook yang Menahan Penonton — 2027-01-15T11:00:00.000Z — published
- Demo Sistem: Komunitas + Kasir + Otomatisasi — 2027-01-22T11:00:00.000Z — published

## Quest existing

- ZZ TEST Fase 3 Quest — draft
- Perkenalkan Dirimu dan Bisnismu — published
- Perbaiki Bio Tiga Barismu — published
- Petakan Satu Bottleneck Operasional — published
- Validasi Ide Produk Digitalmu — published

## Offers aktif

- premium 30 hari — Rp49.000 — active 1
- premium 365 hari — Rp490.000 — active 1
- vip 30 hari — Rp149.000 — active 1
- vip None hari — Rp2.999.000 — active 1
- vip 365 hari — Rp1.490.000 — active 1

Tiers snapshot: standard recap none, premium weekly, vip daily; benefits
Inggris existing. Fase 3 hanya mengisi kolom kosong, tidak menimpa benefits
tanpa snapshot ini sebagai rollback.

## Penyesuaian batch Fase 3 dari fakta

1. Persona baru memakai penanda `seed-sdqdemo-20261231-` +
   `demo31-NN@demo.invalid`; 12 persona lama tidak dihapus/ditimpa.
2. Post dan komentar baru status `published`, bukan `approved`.
3. Avatar persona lama kosong adalah alasan Fase 2 asset; batch baru tidak
   mengandalkan avatar lama.
4. Branding hanya kolom kosong: `about_media_json` kosong; logo/cover/
   tagline/links sudah terisi, jangan ditimpa. Accent biru dicatat, bukan
   diubah diam-diam.
5. Kategori slug baru harus menghindari daftar di atas, termasuk
   `perkenalan`, `diskusi-bisnis`, `konten-marketing`, `sistem-ai`,
   `showcase`, `tanya-jawab` yang sudah ada — pakai yang existing bila cocok.
6. Course/event/quest ZZ TEST existing tidak dihapus batch; screenshot
   memilih surface bersih dan batch menambah konten berpenanda.
7. Email outbox pending 0 dan tetap tidak di-seed; persona `email_all=0`.
8. Rollback Fase 3 = hapus penanda batch + restore snapshot di bawah.

## Snapshot rollback (community + community_tiers)

```json
{
  "community": [
    {
      "id": "sdq",
      "slug": "sdq",
      "name": "Self Dev Quest",
      "description": "A community for people building a normal, capable life: clear mind, honest work, steady growth. Weekly lessons, live sessions, and a pond that grows with you.",
      "visibility": "public",
      "created_at": "2026-12-11T11:27:37.941Z",
      "updated_at": "2026-12-30T00:38:04.113Z",
      "cover_url": "/api/community/media/community/e63c92f2-8843-4ca8-8276-792fcc1f7eed.jpg",
      "join_mode": "open",
      "moderation_default": "first_time",
      "post_min_level": 0,
      "comment_min_level": 0,
      "leaderboard_min_level": 0,
      "broadcast_min_interval_hours": 72,
      "last_broadcast_at": null,
      "site_origin": "https://sdq-dev.nulis.in",
      "owner_user_id": "01M9H7N03HMFZABZDZQGC1PE1V",
      "posting_gate": "first-post",
      "raid_mode": 0,
      "watched_words": "",
      "automod_enabled": 1,
      "automod_blocked_domains": "",
      "automod_hold_shorteners": 1,
      "automod_mention_limit": 5,
      "quota_standard": 0,
      "quota_premium": 0,
      "quota_vip": 0,
      "referral_enabled": 1,
      "referral_reward_days": 30,
      "description_pt": "[{\"_type\":\"block\",\"_key\":\"k2\",\"style\":\"normal\",\"markDefs\":[],\"children\":[{\"_type\":\"span\",\"_key\":\"k1\",\"text\":\"A community for people building a normal, capable life: clear mind, honest work, steady growth. Weekly lessons, live sessions, and a pond that grows with you.\",\"marks\":[]}]}]",
      "level_config": "{\"titles\":[\"Footnote\",\"Margin\",\"Draft\",\"Bookmark\",\"Chapter\",\"Index\",\"Volume\",\"Archive\",\"Canon\"],\"thresholds\":[0,5,20,65,155,515,2015,8015,33015]}",
      "logo_url": "/api/community/media/community/52fb0a1d-133c-4ace-8ff9-c73edf3e65f9.png",
      "tagline": "Small wins, steady growth.",
      "accent_color": "#1d4ed8",
      "links_json": "[{\"platform\":\"website\",\"label\":\"ilhamsafari.com\",\"url\":\"https://ilhamsafari.com\"},{\"platform\":\"facebook\",\"label\":\"Facebook\",\"url\":\"https://www.facebook.com/ilhamsafaricom/\"},{\"platform\":\"instagram\",\"label\":\"Instagram\",\"url\":\"https://www.instagram.com/sdq.is\"},{\"platform\":\"threads\",\"label\":\"Threads\",\"url\":\"https://www.threads.net/@sdq.is\"},{\"platform\":\"linkedin\",\"label\":\"LinkedIn\",\"url\":\"https://www.linkedin.com/in/ilham-safari/\"},{\"platform\":\"pinterest\",\"label\":\"Pinterest\",\"url\":\"https://www.pinterest.com/ilhamsafaricom\"},{\"platform\":\"youtube\",\"label\":\"YouTube\",\"url\":\"https://www.youtube.com/@m.ilhamsafari\"},{\"platform\":\"tiktok\",\"label\":\"TikTok\",\"url\":\"https://www.tiktok.com/@ilhamsafari.com\"},{\"platform\":\"telegram\",\"label\":\"Telegram\",\"url\":\"https://t.me/ilhamsafarichannel\"}]",
      "rules_pt": "[{\"_type\":\"block\",\"_key\":\"k2\",\"style\":\"normal\",\"markDefs\":[],\"children\":[{\"_type\":\"span\",\"_key\":\"k1\",\"text\":\"Be kind and specific. No spam. Ship your wins.\",\"marks\":[]}]}]",
      "welcome_message": "Welcome {name} to {community} — introduce yourself in Introductions.",
      "recap_weekly_day": 1,
      "recap_weekly_hour": 7,
      "about_media_json": "[]"
    }
  ],
  "community_tiers": [
    {
      "community_id": "sdq",
      "slot": "standard",
      "benefits": "Community feed access\nWeekly public lesson\nMonthly live session",
      "active": 1,
      "benefit_hidden": "[]",
      "recap_cadence": "none"
    },
    {
      "community_id": "sdq",
      "slot": "premium",
      "benefits": "All Premium courses\nPrivate Premium chat\nTemplates library\nMonthly Q&A",
      "active": 1,
      "benefit_hidden": "[]",
      "recap_cadence": "weekly"
    },
    {
      "community_id": "sdq",
      "slot": "vip",
      "benefits": "All courses included\n1-on-1 monthly call\nDirect feedback on your systems\nEarly access to everything",
      "active": 1,
      "benefit_hidden": "[]",
      "recap_cadence": "daily"
    }
  ]
}
```

## Risiko

- Role owner staging tidak ada di memberships; owner_user_id menunjuk
  membership editor. Jangan perbaiki di Fase 2/3 tanpa contract terpisah.
- Level titles staging berbeda dari judul aspirational production; contract
  melarang mengubah level_config, jadi ini batas screenshot yang jujur.
- Artefak ZZ TEST di kategori/course/event/quest/uploads bisa bocor ke
  screenshot bila surface dipilih sembarangan.
- Angka bisnis staging sudah tercemar seed lama (12 persona, orders paid 6);
  batch baru berpenanda agar bisa dibedakan dan di-rollback.
- Cache leaderboard/rail TTL 300 detik diperhitungkan di Fase 3/4.

## Next

Fase 2: asset public asli berlisensi untuk avatar/cover/About, manifest
sumber+lisensi, upload via pintu MCP Owner staging. Fase 3 belum mulai.
