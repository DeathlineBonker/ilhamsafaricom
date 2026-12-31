import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const WA = 'https://wa.me/62859106582237?text=Halo%20Henry%2C%20saya%20mau%20tanya%20tentang%20nulis.in%20untuk%20komunitas%20saya.';

test('copy revisi offer terkunci: H1, pain, CTA, anchor', () => {
  const copy = read('src/copy/en.ts');
  assert.match(copy, /Komunitasmu adalah aset\. Simpan di/);
  assert.match(copy, /Course dibajak\. Materi terpencar/);
  assert.match(copy, /kena banned/);
  assert.match(copy, /primaryBtn: 'Tanya lewat WhatsApp'/);
  assert.match(copy, /secondaryBtn: 'Lihat contoh komunitas'/);
  const home = read('src/views/HomeView.astro');
  for (const id of ['kenapa', 'cara-kerja', 'harga', 'faq']) assert.match(home, new RegExp(`id="${id}"`));
  assert.match(home, /https:\/\/sdq\.nulis\.in/);
});

test('harga persis, nol placeholder penawaran', () => {
  const pricing = read('src/data_files/pricing.json');
  assert.match(pricing, /Rp2\.497\.000/);
  assert.match(pricing, /\+Rp500\.000/);
  assert.match(pricing, /Rp9\.997\.000/);
  assert.doesNotMatch(pricing, /lewat penawaran/i);
  const faqs = read('src/data_files/faqs.json');
  assert.match(faqs, /Rp2\.497\.000/);
  assert.match(faqs, /Instalasi tetap di akun/);
});

test('kontak WhatsApp dan email persis', () => {
  const all = ['src/copy/en.ts','src/data_files/navigation.ts','src/data_files/pricing.json','src/data_files/faqs.json','public/llms.txt'].map(read).join('\n');
  assert.ok(all.includes(WA), 'link WA persis tidak ada');
  assert.match(all, /mailto:hello@ilhamsafari\.com/);
  // Kontak hanya di href button/link berlabel; llms.txt (file fakta mesin) dikecualikan.
  const visible = ['src/copy/en.ts','src/data_files/pricing.json','src/data_files/faqs.json','src/data_files/features.json','src/data_files/constants.ts'].map(read).join('\n');
  assert.doesNotMatch(visible, /\+62 859-1065-82237|hello@ilhamsafari\.com/);
  assert.match(visible, /Tanya lewat WhatsApp/);
  assert.match(visible, /Kirim email/);
});

test('component ScrewFast/Preline asli ada', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const dep of ['astro','tailwindcss','@tailwindcss/vite','preline','lenis']) assert.ok(pkg.dependencies[dep], dep);
  assert.match(read('src/layouts/MainLayout.astro'), /import 'preline'/);
  assert.match(read('src/components/sections/misc/FAQ.astro') + read('src/components/ui/blocks/AccordionItem.astro'), /hs-accordion/);
  const notices = read('THIRD-PARTY-NOTICES.md');
  assert.match(notices, /63cd511257d868728d249b0b390f46170be84d40/);
  assert.match(notices, /Copyright \(c\) 2024 Emil Gulamov/);
  assert.match(notices, /Preline UI Fair Use/);
  assert.match(notices, /Lenis/);
});

test('meta/llms konsisten harga kontak', () => {
  const llms = read('public/llms.txt');
  assert.match(llms, /Rp2\.497\.000/);
  assert.match(llms, /Rp9\.997\.000/);
  assert.ok(llms.includes(WA));
  assert.match(read('public/robots.txt'), /Sitemap: https:\/\/nulis\.in\/sitemap\.xml/);
});

test('dist: copy ter-render, Preline ada, nol proof palsu, JS dilaporkan', () => {
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const files = walk(dist);
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Komunitasmu adalah aset\. Simpan di akunmu sendiri\./);
  assert.match(text, /Course dibajak/);
  assert.match(text, /Rp2\.497\.000/);
  assert.match(text, /Rp9\.997\.000/);
  assert.ok(html.includes(WA), 'link WA tidak ter-render');
  assert.match(html, /mailto:hello@ilhamsafari\.com/);
  assert.match(html, /hs-accordion|hs-collapse/);
  assert.doesNotMatch(text, /12\.8k|Trusted by Industry|lewat penawaran|ScrewFast/i);
  const js = files.filter((p) => p.endsWith('.js')).reduce((n,p)=>n+statSync(p).size,0);
  console.log(`client JS bytes: ${js}`);
  assert.ok(js > 0, 'Preline JS harus ada');
});

test('Fase 0 ratchet: nol GitHub button, nol url mati, badge persis (Cloudflare diatur Fase 3)', () => {
  const copyData = ['src/copy/en.ts','src/data_files/pricing.json','src/data_files/faqs.json','src/data_files/features.json','src/data_files/constants.ts','src/data_files/navigation.ts','public/llms.txt'].map(read).join('\n');
  assert.match(copyData, /dedicated infrastructure/i);
  const pricing = JSON.parse(read('src/data_files/pricing.json'));
  assert.equal(pricing.badge, 'Tanpa perpanjang');
  assert.equal(pricing.starterKit.billingFrequency, '/tahun');
  const home = read('src/views/HomeView.astro');
  assert.doesNotMatch(home, /GithubBtn|name="github"|mailto:/);
  assert.match(home, /PrimaryCTA/);
  const pricingSection = read('src/components/sections/pricing/PricingSection.astro');
  assert.doesNotMatch(pricingSection, /url="#"/);
  assert.doesNotMatch(pricingSection, /sdq\.nulis\.in/);
  assert.doesNotMatch(read('src/data_files/navigation.ts'), /socialLinks|github/);
  assert.match(read('src/data_files/navigation.ts'), /https:\/\/allplay\.nulis\.in/);
  assert.ok(existsSync(join(root, 'public/favicon.ico')), 'favicon.ico harus ada');
});

test('Fase 0 dist: nol kontak plain text, harga utuh ter-render', () => {
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(text, /\+62 859-1065-82237|hello@ilhamsafari\.com/);
  assert.match(text, /Tanpa perpanjang/i);
  assert.match(text, /Rp2\.497\.000/);
  assert.match(text, /Tanya lewat WhatsApp/);
  assert.match(text, /Kirim email/);
  assert.ok(html.includes(WA));
  assert.match(html, /mailto:hello@ilhamsafari\.com/);
  assert.doesNotMatch(html, /href="#"/);
});

test('Fase 1 ratchet: CTA 9 (WhatsApp 7 + SDQ 2), email footer saja, pesan per paket beda', () => {
  const pricing = JSON.parse(read('src/data_files/pricing.json'));
  assert.notEqual(pricing.starterKit.purchaseLink, pricing.professionalToolbox.purchaseLink);
  assert.match(decodeURIComponent(pricing.starterKit.purchaseLink), /saya mau mulai 1 tahun/);
  assert.match(decodeURIComponent(pricing.professionalToolbox.purchaseLink), /saya mau ambil lifetime/);
  assert.equal(pricing.btnText, undefined);
  const nav = read('src/data_files/navigation.ts');
  assert.doesNotMatch(nav, /sdq\.nulis\.in/);
  assert.ok(nav.includes(WA), 'nav WhatsApp');
  assert.equal((nav.match(/mailto:/g) || []).length, 1, 'email satu, di footer');
  const faqs = JSON.parse(read('src/data_files/faqs.json'));
  const mulai = faqs.faqs.find((f) => f.question === 'Bagaimana cara mulai?');
  assert.ok(mulai.ctaUrl?.startsWith('https://wa.me/62859106582237?text='), 'FAQ cara mulai tombol WhatsApp');
  assert.match(decodeURIComponent(mulai.ctaUrl), /saya mau mulai dengan nulis\.in/);
  const home = read('src/views/HomeView.astro');
  assert.match(home, /cara%20kerja%20nulis\.in/, 'CTA akhir Cara kerja');
  assert.doesNotMatch(home, /HeroSectionAlt|mailto:/);
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const count = (re) => (html.match(re) || []).length;
  assert.equal(count(/href="https:\/\/wa\.me\//g), 7, 'WhatsApp 7');
  assert.equal(count(/href="https:\/\/sdq\.nulis\.in"/g), 2, 'SDQ secondary maksimal 2');
  assert.equal(count(/href="mailto:/g), 1, 'email footer saja');
  assert.equal(count(/href="https:\/\/(wa\.me|sdq\.nulis\.in)/g), 9, 'total CTA keluar 9');
});

test('Fase 2 ratchet: branding nulis.in, Self Dev Quest maks 2 sebutan contoh, alt akurat', () => {
  const en = read('src/copy/en.ts');
  const faqs = read('src/data_files/faqs.json');
  const llms = read('public/llms.txt');
  const count = (s) => (s.match(/Self Dev Quest/g) || []).length;
  assert.ok(count(en) + count(faqs) <= 2, 'Self Dev Quest maks 2 di copy halaman');
  assert.ok(count(llms) <= 1, 'Self Dev Quest maks 1 di llms.txt');
  assert.match(en, /Self Dev Quest adalah komunitas pertama yang berjalan dengan nulis\.in/);
  assert.match(faqs, /Self Dev Quest adalah komunitas pertama yang berjalan dengan nulis\.in/);
  // Label akurat per ilustrasi, bukan nama brand contoh, dan semuanya beda.
  const alts = [...en.matchAll(/(?:imageAlt|alt):\s*\n?\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(alts.length >= 5, 'lima label ilustrasi');
  assert.equal(new Set(alts).size, alts.length, 'alt tidak generik/duplikat');
  for (const alt of alts) assert.doesNotMatch(alt, /Self Dev Quest/);
  for (const word of ['feed', 'classroom', 'calendar', 'plans', 'alur mulai']) {
    assert.ok(alts.some((a) => a.toLowerCase().includes(word)), `alt menyebut ${word}`);
  }
  for (const alt of alts) assert.match(alt, /^Ilustrasi contoh /, 'alt menyebut ilustrasi contoh, bukan screenshot nyata');
  // Meta/nav/footer/brand selaras nulis.in, nol Self Dev Quest.
  const constants = read('src/data_files/constants.ts');
  const nav = read('src/data_files/navigation.ts');
  const logo = read('src/components/BrandLogo.astro');
  for (const s of [constants, nav, logo]) assert.doesNotMatch(s, /Self Dev Quest/);
  assert.match(constants, /title: 'nulis\.in'/);
  assert.match(constants, /nulis\.in memasang komunitas/);
  assert.match(en, /nulis\.in memasang komunitas/);
  assert.match(logo, /nulis/);
  assert.doesNotMatch(en, /banner: 'Lihat Self Dev Quest/);
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ');
  assert.ok((text.match(/Self Dev Quest/g) || []).length <= 2, 'rendered Self Dev Quest maks 2');
  for (const m of html.matchAll(/alt="([^"]*)"/g)) assert.doesNotMatch(m[1], /Self Dev Quest/);
});

test('Fase 3 ratchet: free plan berbatas, feature berkelompok, kartu dibedakan, nol overclaim', () => {
  const files = ['src/copy/en.ts','src/data_files/pricing.json','src/data_files/faqs.json','src/data_files/features.json','src/data_files/constants.ts','src/data_files/navigation.ts','public/llms.txt'];
  const copyData = files.map(read).join('\n');
  // Dedicated infrastructure maksimal 2 di seluruh copy (termasuk constants Fase 2).
  assert.ok((copyData.match(/dedicated infrastructure/gi) || []).length <= 2, 'dedicated infrastructure maks 2');
  // Nol overclaim free plan.
  assert.doesNotMatch(copyData, /gratis selamanya|selamanya gratis|tanpa batas|bebas biaya selamanya/i);
  // Cloudflare hanya disebut terbatas, selalu dalam kalimat free plan/akun milik pembeli.
  const mentions = copyData.match(/cloudflare/gi) || [];
  assert.ok(mentions.length >= 1 && mentions.length <= 6, 'sebutan Cloudflare terbatas');
  for (const sentence of copyData.split(/(?<=[.\n])/)) {
    if (/cloudflare/i.test(sentence)) assert.match(sentence, /free plan/i, `Cloudflare di luar konteks free plan: ${sentence.slice(0, 80)}`);
  }
  // Angka free plan persis + tanggal cek di hero, FAQ, llms (dicek dokumen resmi 2026-12-31).
  const en = read('src/copy/en.ts');
  const faqsRaw = read('src/data_files/faqs.json');
  const llms = read('public/llms.txt');
  for (const s of [en, faqsRaw, llms]) {
    assert.match(s, /100\.000 request\/hari/);
    assert.match(s, /database( total)? 5 GB/);
    assert.match(s, /penyimpanan file 10 GB/);
    assert.match(s, /31 Desember 2026/);
  }
  const faqs = JSON.parse(faqsRaw);
  const free = faqs.faqs.find((f) => /gratis infra/.test(f.question));
  assert.ok(free, 'FAQ free plan ada');
  assert.match(free.answer, /reset harian atau kamu upgrade akunmu sendiri/);
  assert.match(free.answer, /domain sendiri, email pengirim, Moota, dan Google/);
  // Feature gap lengkap berkelompok manfaat, bukan daftar belanja.
  const features = JSON.parse(read('src/data_files/features.json'));
  assert.equal(features.length, 6, 'enam kelompok manfaat');
  const featText = features.map((f) => `${f.heading} ${f.content}`).join(' ');
  for (const kw of ['mention','reply','search','progress','continue learning','teaser','RSVP','kapasitas','quest','review mentor','frame level','referral','masa tenggang','refund','upgrade prorata','broadcast','recap','export CSV','Editor','Moderator','branding','About','share preview','bahasa Inggris dan Indonesia']) {
    assert.ok(featText.toLowerCase().includes(kw.toLowerCase()), `feature menyebut ${kw}`);
  }
  // MCP sebagai contoh pekerjaan selesai, bukan angka sendirian.
  assert.doesNotMatch(en, /126 owner tools/);
  assert.match(en, /MCP untuk pekerjaan owner yang sama dengan Manage, misalnya/);
  // Pricing: kartu dibedakan durasi, biaya pihak ketiga di kedua kartu, risk line fakta offer saja.
  const pricing = JSON.parse(read('src/data_files/pricing.json'));
  assert.notEqual(pricing.starterKit.description, pricing.professionalToolbox.description);
  assert.match(pricing.starterKit.features.join(' '), /maintenance 1 tahun/);
  assert.match(pricing.professionalToolbox.features.join(' '), /maintenance lifetime/);
  assert.match(pricing.professionalToolbox.features.join(' '), /Tanpa perpanjang masa aktif/);
  for (const card of [pricing.starterKit, pricing.professionalToolbox]) {
    const joined = card.features.join(' ');
    assert.match(joined, /free plan berbatas/);
    assert.match(joined, /Biaya pihak ketiga di akunmu bila dipakai: domain sendiri, email pengirim, Moota, Google/);
  }
  assert.match(pricing.thirdOption, /Instalasi diurus tim/);
  assert.match(pricing.thirdOption, /Selama masa aktif, update, support, dan maintenance termasuk/);
  assert.match(pricing.thirdOption, /instalasi tetap milikmu/);
  // Nol timeline/support karangan, nol angka kompetitor baru di pricing.
  assert.doesNotMatch(JSON.stringify(pricing) + faqsRaw, /hari kerja|jam respons|respons dalam|24 jam|timeline instalasi/i);
  assert.doesNotMatch(JSON.stringify(pricing), /Skool|jutaan rupiah per bulan|\$\d/);
  // Allplay tetap add-on (footer), bukan section sendiri.
  assert.match(read('src/data_files/navigation.ts'), /https:\/\/allplay\.nulis\.in/);
  assert.doesNotMatch(featText, /Allplay/);
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Mulai tanpa bayar infra/);
  assert.match(text, /100\.000 request\/hari/);
  assert.match(text, /free plan berbatas/);
  assert.match(text, /Biaya pihak ketiga di akunmu bila dipakai/);
  assert.doesNotMatch(text, /gratis selamanya|tanpa batas/i);
  assert.ok((text.match(/dedicated infrastructure/gi) || []).length <= 2, 'rendered dedicated maks 2');
});

test('Fase 4 ratchet: ilustrasi component asli, nol screenshot, data generik nulis.in', () => {
  const home = read('src/views/HomeView.astro');
  const en = read('src/copy/en.ts');
  // Nol media screenshot: tidak ada import gambar/webp di HomeView.
  assert.doesNotMatch(home, /@images\/|\.webp|sdq-(feed|classroom|calendar|plans|members)/);
  assert.doesNotMatch(home, /<(HeroSection|FeaturesNavs|TabContent|Avatar)[\s>]|from '[^']*(HeroSection|FeaturesNavs|TabContent|Avatar)/);
  // Lima file screenshot Fase 4 sudah dihapus dari repo.
  for (const f of ['sdq-feed.webp','sdq-classroom.webp','sdq-calendar.webp','sdq-plans.webp','sdq-members.webp']) {
    assert.equal(existsSync(join(root, 'src/images', f)), false, `${f} harus terhapus`);
  }
  // Ilustrasi disusun dari component asli codebase, nol component baru.
  for (const c of ['IconBlock','TabNav','Icon','PrimaryCTA','SecondaryCTA','FeaturesGeneral']) {
    assert.match(home, new RegExp(`<${c}[\\s>]`), `ilustrasi memakai ${c}`);
  }
  assert.match(home, /role="img"/);
  assert.match(home, /aria-label=\{copy\.hero\.imageAlt\}/);
  // Data contoh generik brand nulis.in, dilabeli ilustrasi, nol SDQ/screenshot.
  const ill = en.slice(en.indexOf('illustrations:'));
  assert.match(ill, /Ilustrasi contoh/);
  assert.match(ill, /Komunitasmu · nulis\.in/);
  assert.doesNotMatch(ill, /Self Dev Quest|sdq|screenshot/i);
  for (const kw of ['Diskusi','Leaderboard contoh','Classroom','Progress contoh','RSVP','review mentor','Plans','Chat WhatsApp','Instalasi di akunmu','Komunitas live']) {
    assert.ok(ill.includes(kw), `ilustrasi menyebut ${kw}`);
  }
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(html, /sdq-(feed|classroom|calendar|plans|members)/); // icon brand .webp boleh, screenshot tidak
  assert.match(text, /Ilustrasi contoh/);
  assert.match(text, /Komunitasmu · nulis\.in/);
  assert.match(html, /aria-label="Ilustrasi contoh feed/);
  // CTA keluar tetap 9: tombol ilustrasi bukan link.
  assert.equal((html.match(/href="https:\/\/(wa\.me|sdq\.nulis\.in)/g) || []).length, 9, 'total CTA keluar tetap 9');
});

test('Fase 5 ratchet: sitemap, og banner, legal, theme', () => {
  const meta = read('src/components/Meta.astro');
  assert.match(meta, /og-nulis-in-1200x630\.png/);
  assert.match(meta, /og:image:height" \/>|content="630"/);
  assert.doesNotMatch(meta, /sitemap-index|#facc15/);
  assert.match(meta, /href="\/sitemap\.xml"/);
  assert.match(meta, /theme-color" content="#3F5244"/);
  const sitemap = read('public/sitemap.xml');
  for (const u of ['https://nulis.in/','https://nulis.in/privacy/','https://nulis.in/terms/']) assert.ok(sitemap.includes(u), u);
  assert.equal(existsSync(join(root, 'public/og-nulis-in-1200x630.png')), true);
  assert.equal(existsSync(join(root, 'src/pages/privacy.astro')), true);
  assert.equal(existsSync(join(root, 'src/pages/terms.astro')), true);
  const nav = read('src/data_files/navigation.ts');
  assert.match(nav, /\/privacy\//); assert.match(nav, /\/terms\//);
});
