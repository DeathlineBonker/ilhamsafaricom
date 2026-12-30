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

const sourceFiles = walk(join(root, 'src')).filter((p) => /\.(astro|ts|css)$/.test(p));
const source = sourceFiles.map((p) => readFileSync(p, 'utf8')).join('\n');
const copy = read('src/copy.ts');

test('copy final terkunci: H1, CTA, anchor', () => {
  assert.match(copy, /Komunitasmu adalah aset\. Simpan di akunmu sendiri\./);
  assert.match(copy, /Lihat Self Dev Quest langsung/);
  for (const id of ['kenapa', 'cara-kerja', 'harga', 'faq']) assert.match(copy, new RegExp(`'${id}'`));
  assert.match(copy, /Tahunan atau lifetime\. Angkanya lewat penawaran\./);
  assert.match(copy, /126 owner tools/);
});

test('satu gaya CTA filled, semua ke SDQ', () => {
  const cta = read('src/components/PrimaryCTA.astro');
  assert.match(cta, /bg-sage/);
  assert.match(copy, /ctaHref: 'https:\/\/sdq\.nulis\.in'/);
  const filled = source.match(/bg-sage[^-]/g) ?? [];
  assert.ok(filled.length <= 3, `gaya filled menyebar: ${filled.length}`);
});

test('nol harga/kontak/testimoni karangan', () => {
  for (const bad of [/Rp\s?\d/, /\$\d/, /testimoni/i, /rating/i, /whatsapp/i, /hubungi kami/i]) {
    assert.doesNotMatch(copy, bad);
  }
});

test('nol Preline/GSAP/Lenis di source dan dependency', () => {
  assert.doesNotMatch(source, /preline|gsap|lenis|hs-/i);
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['@tailwindcss/vite', 'astro', 'tailwindcss']);
});

test('meta/OG/llms konsisten', () => {
  assert.match(copy, /nulis\.in — Sistem Komunitas di Akunmu Sendiri/);
  const llms = read('public/llms.txt');
  assert.match(llms, /126 owner tools/);
  assert.match(llms, /Angka final belum dipublikasikan/);
  assert.match(read('public/robots.txt'), /Sitemap: https:\/\/nulis\.in\/sitemap\.xml/);
});

test('notice lisensi ScrewFast ada, Preline dinyatakan tidak dipakai', () => {
  const notices = read('THIRD-PARTY-NOTICES.md');
  assert.match(notices, /Copyright \(c\) 2024 Emil Gulamov/);
  assert.match(notices, /MIT License/);
  assert.match(notices, /Preline.*tidak dipakai/);
});

test('dist: nol JS client, budget gambar, copy ter-render', () => {
  const dist = join(root, 'dist');
  if (!existsSync(dist)) return;
  const files = walk(dist);
  const js = files.filter((p) => p.endsWith('.js'));
  assert.deepEqual(js, [], `JS client ditemukan: ${js.join(', ')}`);
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Komunitasmu adalah aset\. Simpan di akunmu sendiri\./);
  assert.match(text, /Self Dev Quest sudah berjalan dengan sistem ini\./);
  assert.doesNotMatch(html, /preline|gsap|lenis|hs-/i);
  const img = statSync(join(dist, 'images/sdq-home.webp')).size;
  assert.ok(img <= 200 * 1024, `gambar ${img} byte > 200 KB`);
  const css = files.filter((p) => p.endsWith('.css')).reduce((n, p) => n + statSync(p).size, 0);
  assert.ok(css <= 60 * 1024, `CSS ${css} byte > 60 KB`);
});
