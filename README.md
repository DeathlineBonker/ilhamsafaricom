# ilhamsafaricom

Website Ilham Safari — dibangun dari nol di atas [EmDash CMS](https://emdashcms.com) (Astro + Cloudflare Workers, D1, R2).

## Stack

- **CMS:** EmDash 1.7.1 (template marketing resmi, varian Cloudflare)
- **Framework:** Astro 7 + React 19
- **Infra:** Cloudflare Workers (staging: `ilhamsafaricom-staging`), D1, R2
- **Package manager:** npm

## Perintah

```bash
npm run dev      # dev server (http://localhost:4321)
npm run build    # build produksi
npm run preview  # preview hasil build
npm run deploy   # build + deploy ke Cloudflare
npm run typecheck # astro check
```

Admin: `/_emdash/admin` (setup wizard saat pertama kali jalan).

## Plugin

- `plugins/mailketing` — pengiriman email transaksional via Mailketing API (hook `email:deliver` eksklusif). Token lewat secret `MAILKETING_API_TOKEN`, tidak pernah masuk repo.
- `plugins/connected-apps` — layar "Connected apps" (daftar koneksi OAuth). Saat ini baru rules + deskriptor; admin UI dan API route-nya masih harus dibangun (kontrak lanjutan).

## Struktur

- `seed/seed.json` — skema + konten demo (tema marketing: home, pricing, contact)
- `src/pages/` — halaman server-rendered (`index.astro`, `[slug].astro`, `home.astro`, `404.astro`)
- `src/components/blocks/` — 11 block marketing (hero, features, pricing, FAQ, dll)
- `.agents/skills/` — skill agen EmDash (building-emdash-site, creating-plugins, emdash-cli)

## Playbook

Cara kerja repo ini (development, DevOps, e2e, provisioning) ada di `PLAYBOOK.md` — ditulis agar bisa diikuti agen apa pun, bukan cuma satu alat.
