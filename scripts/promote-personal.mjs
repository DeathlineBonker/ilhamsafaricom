// Promote website pribadi staging -> production: clone utuh.
// Jalan hanya di GitHub Actions (step promote_personal).
// Database pribadi staging di-export utuh lalu di-import ke
// database pribadi production. SDQ databasenya terpisah dan
// tidak disentuh. Salin tabel isi satu-satu sudah terbukti
// gagal (users.email, trigger media usage), jadi jangan balik.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SRC_ENV = "personal-staging";
const DST_ENV = "personal-production";

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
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
console.log(`clone utuh ${src.db} -> ${dst.db}`);

// 1. Inventaris kedua database. Gagal di sini = belum menulis.
const inventory = (db, env) => ({
  plain: query(db, env,
    "SELECT name FROM pragma_table_list WHERE schema='main' " +
    "AND type='table' ORDER BY name").map((r) => r.name),
  virtual: query(db, env,
    "SELECT l.name AS name, m.sql AS sql FROM pragma_table_list l " +
    "JOIN sqlite_master m ON m.name=l.name WHERE l.schema='main' " +
    "AND l.type='virtual' ORDER BY l.name"),
  objects: query(db, env,
    "SELECT type, name, tbl_name, sql FROM sqlite_master " +
    "WHERE type IN ('index','trigger','view') AND sql IS NOT NULL " +
    "ORDER BY type, name"),
});
const srcInv = inventory(src.db, SRC_ENV);
const dstInv = inventory(dst.db, DST_ENV);
// _cf_KV milik D1 sendiri, sqlite_sequence internal SQLite:
// tidak di-export, tidak dihapus di tujuan.
const INTERNAL = new Set(["_cf_KV", "sqlite_sequence"]);
const srcTables = srcInv.plain.filter((t) => !INTERNAL.has(t));
if (!srcTables.includes("ec_pages"))
  throw new Error("ec_pages tidak ada di staging pribadi");
console.log(`tabel staging: ${srcTables.length}, ` +
  `virtual/FTS: ${srcInv.virtual.map((v) => v.name).join(", ") || "tidak ada"}`);

// Jumlah baris sumber, untuk bukti sesudah import.
const counts = (db, env, tables) => {
  const out = {};
  // UNION ALL dibatasi SQLite; hitung per 40 tabel.
  for (let i = 0; i < tables.length; i += 40)
    for (const r of query(db, env, tables.slice(i, i + 40).map((t) =>
      `SELECT ${literal(t)} AS t, count(*) AS n FROM ${q(t)}`)
      .join(" UNION ALL "))) out[r.t] = r.n;
  return out;
};
const srcCounts = counts(src.db, SRC_ENV, srcTables);

// Media yang dirujuk baris media staging.
const mediaTable = ["media", "_emdash_media"]
  .find((t) => srcTables.includes(t));
const mediaRows = mediaTable
  ? query(src.db, SRC_ENV, `SELECT * FROM ${q(mediaTable)}`) : [];

// 2. Bookmark cadangan production sebelum menulis apa pun.
console.log("bookmark production sebelum menulis:");
console.log(wrangler([
  "d1", "time-travel", "info", dst.db, `--env=${DST_ENV}`,
]));

// 3. Export utuh tiap tabel biasa staging (skema + data).
// Export satu database penuh ditolak D1 bila ada virtual
// table/FTS, jadi tabel biasa di-export satu per satu dan
// virtual table dibuat ulang sesudah import. Index, trigger,
// dan view dipasang sesudah data masuk, supaya trigger
// EmDash tidak menolak import seperti cara lama.
const tmp = mkdtempSync(join(tmpdir(), "promote-personal-"));
const parts = ["PRAGMA foreign_keys=OFF;"];

// Bersihkan skema tujuan di file yang sama, kecuali _cf_KV.
for (const o of dstInv.objects.filter((o) => o.type !== "index"))
  parts.push(`DROP ${o.type.toUpperCase()} IF EXISTS ${q(o.name)};`);
for (const v of dstInv.virtual)
  parts.push(`DROP TABLE IF EXISTS ${q(v.name)};`);
for (const t of dstInv.plain.filter((t) => !INTERNAL.has(t)))
  parts.push(`DROP TABLE IF EXISTS ${q(t)};`);

for (const t of srcTables) {
  const file = join(tmp, `export-${t}.sql`);
  wrangler([
    "d1", "export", src.db, "--remote", `--env=${SRC_ENV}`,
    `--table=${t}`, `--output=${file}`,
  ]);
  const sql = readFileSync(file, "utf8")
    .replace(/PRAGMA foreign_keys=ON;/gi, "")
    .replace(/^\s*(BEGIN TRANSACTION|COMMIT);?\s*$/gim, "");
  parts.push(sql);
  console.log(`export ${t}: ${srcCounts[t]} baris`);
}

// Virtual table/FTS dibuat ulang dari DDL staging persis.
for (const v of srcInv.virtual) {
  if (!v.sql) throw new Error(`DDL virtual ${v.name} tidak terbaca`);
  parts.push(v.sql.replace(/;\s*$/, "") + ";");
}
// Index, trigger, view sesudah data. Objek milik virtual/
// shadow table dibuat otomatis oleh DDL virtual, dilewati.
const virtualNames = new Set(srcInv.virtual.map((v) => v.name));
for (const o of srcInv.objects) {
  if (virtualNames.has(o.tbl_name)) continue;
  if (srcInv.virtual.some((v) => o.tbl_name.startsWith(v.name + "_")))
    continue;
  parts.push(o.sql
    .replace(/^CREATE (UNIQUE )?INDEX /i, "CREATE $1INDEX IF NOT EXISTS ")
    .replace(/^CREATE TRIGGER /i, "CREATE TRIGGER IF NOT EXISTS ")
    .replace(/^CREATE VIEW /i, "CREATE VIEW IF NOT EXISTS ")
    .replace(/;\s*$/, "") + ";");
}
parts.push("PRAGMA foreign_keys=ON;");

// 4. File media disalin sebelum database ditimpa.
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

// 5. Satu import utuh ke production.
const sqlFile = join(tmp, "clone.sql");
writeFileSync(sqlFile, parts.join("\n") + "\n");
wrangler(["d1", "execute", dst.db, "--remote",
  `--env=${DST_ENV}`, "--file", sqlFile]);
console.log("import utuh selesai");

// 6. Isi FTS: external-content cukup rebuild dari tabel
// induknya; FTS biasa disalin barisnya dari staging.
for (const v of srcInv.virtual) {
  if (!/fts5/i.test(v.sql)) continue;
  if (/content\s*=/i.test(v.sql)) {
    query(dst.db, DST_ENV,
      `INSERT INTO ${q(v.name)}(${q(v.name)}) VALUES('rebuild')`);
    console.log(`FTS ${v.name}: rebuild`);
    continue;
  }
  const cols = query(src.db, SRC_ENV, `PRAGMA table_info(${q(v.name)})`)
    .map((r) => r.name).filter((c) => !c.startsWith(v.name));
  const rows = query(src.db, SRC_ENV,
    `SELECT ${cols.map(q).join(",")} FROM ${q(v.name)}`);
  if (rows.length) {
    const file = join(tmp, `fts-${v.name}.sql`);
    writeFileSync(file, rows.map((r) =>
      `INSERT INTO ${q(v.name)} (${cols.map(q).join(",")}) VALUES (${
        cols.map((c) => literal(r[c])).join(",")});`).join("\n") + "\n");
    wrangler(["d1", "execute", dst.db, "--remote",
      `--env=${DST_ENV}`, "--file", file]);
  }
  console.log(`FTS ${v.name}: ${rows.length} baris disalin`);
}

// 7. Bukti: jumlah baris tiap tabel tujuan = sumber.
const dstCounts = counts(dst.db, DST_ENV, srcTables);
for (const t of srcTables) {
  console.log(`${t}: sumber ${srcCounts[t]} = tujuan ${dstCounts[t]}`);
  if (dstCounts[t] !== srcCounts[t])
    throw new Error(`jumlah baris ${t} beda sesudah clone`);
}
console.log("clone utuh exact 1:1 selesai");
