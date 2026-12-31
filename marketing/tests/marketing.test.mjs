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

test('Fase 0 ratchet: nol Cloudflare, nol GitHub button, nol url mati, badge persis', () => {
  const copyData = ['src/copy/en.ts','src/data_files/pricing.json','src/data_files/faqs.json','src/data_files/features.json','src/data_files/constants.ts','src/data_files/navigation.ts','public/llms.txt'].map(read).join('\n');
  assert.doesNotMatch(copyData, /cloudflare/i);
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

test('Fase 0 dist: nol kontak plain text, nol Cloudflare, harga utuh ter-render', () => {
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(text, /\+62 859-1065-82237|hello@ilhamsafari\.com/);
  assert.doesNotMatch(text, /cloudflare/i);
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
  assert.match(decodeURIComponent(home), /cara kerja nulis\.in/, 'CTA akhir Cara kerja');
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
  // Alt akurat per gambar, bukan nama brand contoh, dan semuanya beda.
  const alts = [...en.matchAll(/(?:imageAlt|alt):\s*\n?\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(alts.length >= 5, 'lima alt gambar');
  assert.equal(new Set(alts).size, alts.length, 'alt tidak generik/duplikat');
  for (const alt of alts) assert.doesNotMatch(alt, /Self Dev Quest/);
  for (const word of ['Feed', 'Classroom', 'Calendar', 'plans', 'member']) {
    assert.ok(alts.some((a) => a.includes(word)), `alt menyebut ${word}`);
  }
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
