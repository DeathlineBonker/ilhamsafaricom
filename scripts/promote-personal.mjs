// Promote website pribadi staging -> production, exact 1:1.
// Jalan hanya di GitHub Actions (step promote_personal).
// SDQ/member/demo tidak disentuh: hanya tabel isi website
// pribadi di bawah yang disalin.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SRC_ENV = "personal-staging";
const DST_ENV = "personal-production";

// Tabel isi EmDash website pribadi. ec_* = tabel konten per
// koleksi (ec_pages, ec_posts, ...). Di luar daftar ini tidak
// disalin: community_*, ba_*, payment_*, analytics_*,
// auth/session/oauth/credentials, email inbox, plugin secret.
const TABLES = new Set([
  "_emdash_collections", "_emdash_fields", "_emdash_sections",
  "revisions", "_emdash_revisions",
  "media", "_emdash_media", "_emdash_media_usage",
  "byline", "_emdash_bylines",
  "content_bylines", "_emdash_content_bylines",
  "taxonomies", "_emdash_taxonomy_defs", "content_taxonomies",
  "content_seo", "_emdash_content_seo",
  "redirects", "_emdash_redirects",
]);
const isContentTable = (name) =>
  name.startsWith("ec_") || TABLES.has(name);

// Urutan hapus: relasi dulu, induk terakhir. Sisip kebalikannya.
const DELETE_ORDER = [
  "content_bylines", "_emdash_content_bylines", "content_taxonomies",
  "content_seo", "_emdash_content_seo",
  "revisions", "_emdash_revisions", "_emdash_media_usage",
];
const rank = (name) => {
  const i = DELETE_ORDER.indexOf(name);
  if (i >= 0) return i;
  if (name.startsWith("ec_")) return 20;
  if (name === "media" || name === "_emdash_media") return 30;
  if (name.includes("byline")) return 31;
  if (name.includes("taxonom")) return 32;
  return 40; // collections/fields/sections/redirects
};

function wrangler(args, opts = {}) {
  return execFileSync("npx", ["wrangler", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
}

function query(db, env, sql) {
  const out = wrangler([
    "d1", "execute", db, "--remote", `--env=${env}`,
    "--json", "--command", sql,
  ]);
  const start = out.indexOf("[");
  if (start < 0) throw new Error(`wrangler d1 ${db}: no JSON output`);
  return JSON.parse(out.slice(start))[0].results;
}

const q = (ident) => `"${ident.replaceAll('"', '""')}"`;
const literal = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replaceAll("'", "''")}'`;
};

// Nama D1/R2 dibaca dari wrangler.jsonc, satu tempat deklarasi.
const raw = readFileSync("wrangler.jsonc", "utf8");
const cfg = JSON.parse(
  raw.replace(/(?<!:)\/\/[^\n]*/g, "").replace(/,(\s*[}\]])/g, "$1"),
);
const envCfg = (env) => {
  const e = cfg.env[env];
  const db = e.d1_databases.find((d) => d.binding === "DB");
  const bucket = e.r2_buckets.find((b) => b.binding === "MEDIA");
  if (!db || !bucket) throw new Error(`wrangler.jsonc env.${env} incomplete`);
  return { db: db.database_name, bucket: bucket.bucket_name };
};
const src = envCfg(SRC_ENV);
const dst = envCfg(DST_ENV);
console.log(`promote ${src.db} -> ${dst.db}`);

// 1. Periksa dulu: bisa baca staging, skema cocok. Gagal di
// sini = berhenti sebelum menulis apa pun.
const tableRows = (db, env) =>
  query(db, env,
    "SELECT name, sql FROM sqlite_master WHERE type='table'");
const srcTableRows = tableRows(src.db, SRC_ENV);
const srcTables = srcTableRows.map((r) => r.name);
const dstTables = new Set(tableRows(dst.db, DST_ENV).map((r) => r.name));
const tables = srcTables.filter(isContentTable).sort(
  (a, b) => rank(a) - rank(b) || a.localeCompare(b),
);
if (!tables.includes("ec_pages"))
  throw new Error("ec_pages tidak ada di staging pribadi");
// Tabel isi yang belum ada di production dibuat persis dari
// DDL staging (mis. content_taxonomies di database baru).
const missingDdl = [];
for (const t of tables) {
  if (dstTables.has(t)) continue;
  const ddl = srcTableRows.find((r) => r.name === t)?.sql;
  if (!ddl) throw new Error(`DDL tabel ${t} tidak terbaca dari staging`);
  missingDdl.push(ddl + ";");
  const indexes = query(src.db, SRC_ENV,
    `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=${literal(t)} AND sql IS NOT NULL`);
  for (const i of indexes) missingDdl.push(i.sql + ";");
  console.log(`tabel ${t} belum ada di production, dibuat dari DDL staging`);
}

const columns = (db, env, t) =>
  query(db, env, `PRAGMA table_info(${q(t)})`).map((r) => r.name);
const plan = [];
for (const t of tables) {
  const cols = columns(src.db, SRC_ENV, t);
  const dstCols = dstTables.has(t) ? columns(dst.db, DST_ENV, t) : cols;
  if (JSON.stringify(cols) !== JSON.stringify(dstCols))
    throw new Error(`skema ${t} beda staging vs production`);
  const rows = query(src.db, SRC_ENV, `SELECT * FROM ${q(t)}`);
  plan.push({ table: t, cols, rows });
  console.log(`${t}: ${rows.length} baris`);
}

// options: hanya pengaturan situs (site:), bukan secret plugin.
let optionsPlan = null;
if (srcTables.includes("options") && dstTables.has("options")) {
  const cols = columns(src.db, SRC_ENV, "options");
  if (!cols.includes("name"))
    throw new Error("options tanpa kolom name, berhenti");
  const rows = query(src.db, SRC_ENV,
    "SELECT * FROM options WHERE name LIKE 'site:%'");
  optionsPlan = { cols, rows };
  console.log(`options site:*: ${rows.length} baris`);
}

// users: hanya author yang dirujuk konten, tanpa kredensial.
let usersPlan = null;
const authorIds = new Set();
for (const p of plan)
  for (const r of p.rows) {
    if (r.author_id) authorIds.add(r.author_id);
    if (r.user_id) authorIds.add(r.user_id);
  }
if (authorIds.size && srcTables.includes("users") && dstTables.has("users")) {
  const cols = columns(src.db, SRC_ENV, "users");
  const ids = [...authorIds].map(literal).join(",");
  const rows = query(src.db, SRC_ENV,
    `SELECT * FROM users WHERE id IN (${ids})`)
    .map((r) => {
      const clean = { ...r };
      for (const c of cols)
        if (/password|secret|token|credential/i.test(c)) clean[c] = null;
      return clean;
    });
  // Email yang sudah ada di production (admin) tidak ditimpa
  // dan tidak diduplikat; byline tetap yang tampil di konten.
  const dstUsers = query(dst.db, DST_ENV, "SELECT id, email FROM users");
  const kept = rows.filter((r) =>
    !dstUsers.some((d) => d.email === r.email && d.id !== r.id));
  if (kept.length !== rows.length)
    console.log("users author: email sudah ada di production, dilewati");
  usersPlan = { cols, rows: kept };
  console.log(`users author: ${kept.length} baris`);
}

// 2. Bookmark cadangan production sebelum menulis.
console.log("bookmark production sebelum menulis:");
console.log(wrangler([
  "d1", "time-travel", "info", dst.db, `--env=${DST_ENV}`,
]));

// 3. File media yang dirujuk disalin dulu; gagal = DB utuh.
const mediaRows = plan
  .filter((p) => p.table === "media" || p.table === "_emdash_media")
  .flatMap((p) => p.rows);
const tmp = mkdtempSync(join(tmpdir(), "promote-personal-"));
let copied = 0;
for (const r of mediaRows) {
  const key = r.storage_key ?? r.key ?? r.path;
  if (!key || /^https?:\/\//.test(key)) continue;
  const file = join(tmp, `obj-${copied}`);
  wrangler(["r2", "object", "get", `${src.bucket}/${key}`,
    "--remote", "--file", file]);
  const put = ["r2", "object", "put", `${dst.bucket}/${key}`,
    "--remote", "--file", file];
  const type = r.mime_type ?? r.content_type;
  if (type) put.push("--content-type", type);
  wrangler(put);
  copied++;
}
console.log(`media tersalin: ${copied} objek`);

// 4. Cermin tabel dalam satu file SQL: hapus isi tujuan,
// sisip isi sumber persis.
// Trigger EmDash (mis. media usage capture) menolak salin
// langsung; trigger tujuan dilepas selama cermin, dipasang
// lagi persis sesudahnya dalam file SQL yang sama.
const triggerTables = [...plan.map((p) => p.table), "options", "users"];
const triggers = query(dst.db, DST_ENV,
  `SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name IN (${
    triggerTables.map(literal).join(",")}) AND sql IS NOT NULL`);
if (triggers.length)
  console.log(`trigger dilepas sementara: ${triggers.map((t) => t.name).join(", ")}`);
const lines = ["PRAGMA foreign_keys=OFF;", ...missingDdl,
  ...triggers.map((t) => `DROP TRIGGER IF EXISTS ${q(t.name)};`)];
for (const p of plan) lines.push(`DELETE FROM ${q(p.table)};`);
if (optionsPlan)
  lines.push("DELETE FROM options WHERE name LIKE 'site:%';");
if (usersPlan && usersPlan.rows.length)
  lines.push(`DELETE FROM users WHERE id IN (${
    usersPlan.rows.map((r) => literal(r.id)).join(",")});`);
const insert = (table, cols, rows) => {
  for (const r of rows)
    lines.push(`INSERT INTO ${q(table)} (${cols.map(q).join(",")}) VALUES (${
      cols.map((c) => literal(r[c])).join(",")});`);
};
if (usersPlan) insert("users", usersPlan.cols, usersPlan.rows);
for (const p of [...plan].reverse()) insert(p.table, p.cols, p.rows);
if (optionsPlan) insert("options", optionsPlan.cols, optionsPlan.rows);

for (const t of triggers) lines.push(t.sql + ";");
const sqlFile = join(tmp, "promote.sql");
writeFileSync(sqlFile, lines.join("\n") + "\n");
wrangler(["d1", "execute", dst.db, "--remote",
  `--env=${DST_ENV}`, "--file", sqlFile]);

// 5. Jumlah baris sumber dan tujuan harus sama.
for (const p of plan) {
  const n = query(dst.db, DST_ENV,
    `SELECT count(*) AS n FROM ${q(p.table)}`)[0].n;
  console.log(`${p.table}: sumber ${p.rows.length} = tujuan ${n}`);
  if (n !== p.rows.length)
    throw new Error(`jumlah baris ${p.table} beda sesudah salin`);
}
console.log("promote exact 1:1 selesai");
