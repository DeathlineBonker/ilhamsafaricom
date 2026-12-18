# PLAYBOOK — ilhamsafaricom

Playbook agent-agnostic untuk repo ini. Bisa diikuti Muse, Lovable, Claude, atau agen lain. Jangan mengandalkan keunikan satu alat.

## 0. Prinsip

- **Pembagian peran (keputusan owner, 2026-12-14): Muse yang menangani semua eksekusi end-to-end** — development, branch, PR, merge, deploy staging, deploy production, dan verifikasi live. **Owner menentukan arah, standar, dan kualitas project**, serta menyetujui kontrak sebelum eksekusi. Owner tidak lagi merge atau deploy manual.
- Satu kontrak satu waktu, berurutan. Tidak ada parallel development.
- Pahami dulu sampai ke atomnya, buat kontrak (file apa yang berubah), tunjukkan di chat, tunggu persetujuan, baru eksekusi.
- Jangan tulis kode repo sebelum kontrak disetujui.
- Verifikasi dari keadaan sebenarnya (live), bukan dari memori. Sebelum menjawab status PR/repo/deploy, cek GitHub live.
- Pekerjaan dianggap selesai hanya setelah terpasang dan terverifikasi live di production — PR yang belum merge/deploy bukan hasil akhir. Laporkan status dengan jujur: apa yang sudah live, apa yang masih menunggu.
- Rahasia (token, key) tidak pernah masuk repo atau chat. Token Mailketing diisi di Cloudflare secrets.

## 1. Development

```bash
npm install        # install (butuh Node 22.23.4+)
npm run dev        # http://localhost:4321, admin di /_emdash/admin
npm run build      # build produksi (harus lolos sebelum commit)
npm run typecheck  # astro check
```

- Semua halaman konten server-rendered (`output: "server"`). Jangan pakai `getStaticPaths()` untuk konten CMS.
- Konten diedit lewat admin atau seed (`seed/seed.json`), bukan hardcode di template.
- Block baru: tambah tipe di seed + komponen di `src/components/blocks/`, daftarkan di `MarketingBlocks.astro`.
- Plugin native didaftarkan di `astro.config.mjs` → `emdash({ plugins: [...] })` dengan descriptor dari `plugins/<nama>/src/index.ts`.

## 2. Preview

- Preview lokal: `npm run dev` (verifikasi + screenshot oleh agen).
- Preview untuk owner: deploy staging, buka `dev.ilhamsafari.com` + preview admin EmDash (butuh `EMDASH_PREVIEW_SECRET`).
- Tidak ada tunnel localhost. Jangan janjikan preview lewat localhost ke owner.

## 3. DevOps (GitHub Actions)

- Workflow deploy staging: `.github/workflows/deploy-staging.yml` — jalan saat push ke `main` + manual.
  Urutan: checkout → install (`npm ci`) → typecheck → build → apply migrasi D1 → sync secrets → `wrangler deploy --env staging` (retry 3x untuk error 10021).
- Workflow deploy production: `.github/workflows/deploy-production.yml` — pola sama, env production. Muse yang menjalankan deploy production setelah staging terbukti jalan; owner tidak perlu menekan tombol apa pun.
- Secrets GitHub yang dibutuhkan: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `EMDASH_AUTH_SECRET`, `EMDASH_ENCRYPTION_KEY`, `EMDASH_PREVIEW_SECRET`, `EMDASH_OAUTH_GOOGLE_CLIENT_ID`, `EMDASH_OAUTH_GOOGLE_CLIENT_SECRET`, `BETTER_AUTH_SECRET`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `COMMUNITY_HASH_SECRET` (daftar lengkap: `docs/environment-manifest.md`).
- Perhatian: kondisi `if:` di workflow harus menyebut repo ini (`ilhamsafaricom`), bukan repo lama.

## 4. Provisioning (Cloudflare)

- Worker staging: `ilhamsafaricom-staging`; Worker production: `ilhamsafaricom-production`.
- D1: `ilhamsafaricom-staging` / `ilhamsafaricom-production`. R2: `ilhamsafaricom-staging-media` / `ilhamsafaricom-production-media`.
- Nama di `wrangler.jsonc` harus sama dengan yang diprovision. Deploy pertama membuat D1 + R2 otomatis.
- Secrets hidup di GitHub Environment (staging + production), disinkronkan workflow saat deploy — tidak pernah dipasang tangan di Cloudflare. Daftar wajib: `docs/environment-manifest.md` §2. Token Mailketing adalah plugin settings di admin EmDash, bukan env secret.
- Passkey terikat ke hostname saat setup — custom domain dinyatakan di `wrangler.jsonc` sebelum wizard setup. Wizard setup terbuka untuk siapa saja yang sampai duluan — selesaikan langsung setelah deploy pertama.
- DNS `dev.ilhamsafari.com` dan `ilhamsafari.com` TIDAK dipindah sampai staging terbukti jalan dan owner menyetujui.

## 5. E2E test

- Hanya di staging, hanya akun dummy + data dummy. Production diverifikasi Muse dari live state (status HTTP, redirect, binding); tes dengan akun asli owner dilakukan owner bila memang hanya dia yang bisa, dan itu dilaporkan sebagai langkah tersisa, bukan dianggap selesai.
- Yang harus dites: homepage + pricing + contact render; login dummy; kirim email test Mailketing; connected-apps; search (kalau sudah ada).
- Playwright belum terpasang di semua mesin — install dulu (`npm i -D playwright` + download browser) saat setup e2e.

## 6. Kontrak berikutnya (belum dikerjakan)

- Universal search (LiveSearch bawaan EmDash + tandai field `searchable`).
- Email inbox (dibangun fresh — tidak ada di repo lama).
- Brand Ilham Safari (override token di `src/styles/theme.css`: font Cormorant + Times, palette warm paper).
- Connected-apps: bangun `admin.tsx` + `src/pages/api/connected-apps.ts` yang hilang.
