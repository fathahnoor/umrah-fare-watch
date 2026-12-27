// Build statis terisolasi untuk GitHub Pages (subpath /umrah-fare-watch/).
//
// - Hanya menyalin aset frontend dari src/ui/public lewat allowlist ekstensi,
//   sehingga sumber server, log, file env, dan database tidak mungkin ikut.
// - Menulis config.js dengan apiBase dari UFW_API_BASE (wajib HTTPS, tanpa
//   kredensial, query, atau hash). Tanpa UFW_API_BASE situs tetap dibangun,
//   dan UI menampilkan status "API belum terhubung" (bukan data demo).
// - Menyuntikkan CSP meta yang membatasi connect-src ke origin API.
// - Menambah 404.html (salinan index.html) dan .nojekyll.
//
// Usage: UFW_API_BASE=https://api.contoh.id node scripts/build-pages.mjs [outDir]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const SRC = path.join(ROOT, "src", "ui", "public");

export const ALLOWED_EXTENSIONS = new Set([".html", ".css", ".js", ".png", ".svg", ".ico", ".webmanifest", ".txt"]);
const FORBIDDEN_NAME = /(^\.env)|(\.db$)|(\.sqlite)|(\.log$)|(\.ts$)|(\.map$)/i;

/** Validasi UFW_API_BASE. Mengembalikan "" bila kosong, string origin+path bila
 * valid, atau melempar Error bila tidak aman. */
export function validateApiBase(raw) {
  if (raw == null || String(raw).trim() === "") {
    return "";
  }
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error("UFW_API_BASE bukan URL yang valid");
  }
  if (url.protocol !== "https:") {
    throw new Error("UFW_API_BASE wajib HTTPS untuk GitHub Pages");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("UFW_API_BASE tidak boleh memuat kredensial, query, atau hash");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function jsString(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function buildCsp(apiBase) {
  const apiOrigin = apiBase ? new URL(apiBase).origin : null;
  const connect = ["'self'", ...(apiOrigin ? [apiOrigin] : []), "https://*.histats.com"];
  return [
    "default-src 'self'",
    "script-src 'self' https://*.histats.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://*.histats.com",
    `connect-src ${connect.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

function copyAllowlisted(srcDir, destDir) {
  const copied = [];
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      copied.push(...copyAllowlisted(from, to).map((p) => path.join(entry.name, p)));
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext) || FORBIDDEN_NAME.test(entry.name) || entry.name === "config.js") {
      continue;
    }
    cpSync(from, to);
    copied.push(entry.name);
  }
  return copied;
}

/** Validasi dan rampingkan berkas harga acuan sebelum ikut terbit. Hanya
 * kolom yang dikenal yang disalin; berkas yang mencurigakan ditolak. */
export function sanitizeReference(raw) {
  if (raw.length > 200_000) throw new Error("reference-prices.json terlalu besar");
  if (/api_key|SERPAPI_API_KEY/i.test(raw)) throw new Error("reference-prices.json memuat nama kunci; ditolak");
  const v = JSON.parse(raw);
  if (!v || v.schema !== "ufw-reference-v1" || !Array.isArray(v.items) || v.items.length > 50) {
    throw new Error("reference-prices.json tidak sesuai skema ufw-reference-v1");
  }
  const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const str = (x, max = 200) => (typeof x === "string" ? x.slice(0, max) : null);
  const hotel = (h) => (h && typeof h === "object" ? { name: str(h.name, 120), distanceKm: num(h.distanceKm) } : null);
  return {
    schema: "ufw-reference-v1",
    label: str(v.label),
    generatedAt: str(v.generatedAt, 40),
    source: str(v.source),
    searchesUsed: num(v.searchesUsed),
    maxSearches: num(v.maxSearches),
    items: v.items.map((i) => ({
      id: str(i.id, 40),
      label: str(i.label, 120),
      origin: str(i.origin, 3),
      departureDate: str(i.departureDate, 10),
      travellers: { adults: num(i.travellers?.adults), children: num(i.travellers?.children), rooms: num(i.travellers?.rooms) },
      nights: { makkah: num(i.nights?.makkah), madinah: num(i.nights?.madinah) },
      pattern: str(i.pattern, 20),
      checkedAt: str(i.checkedAt, 40),
      status: ["LENGKAP", "SEMENTARA", "TIDAK_ADA_HARGA"].includes(i.status) ? i.status : "TIDAK_ADA_HARGA",
      totalIdrMinor: num(i.totalIdrMinor),
      perPersonIdrMinor: num(i.perPersonIdrMinor),
      parts: { flight: num(i.parts?.flight), makkah: num(i.parts?.makkah), madinah: num(i.parts?.madinah) },
      airline: str(i.airline, 80),
      makkahHotel: hotel(i.makkahHotel),
      madinahHotel: hotel(i.madinahHotel),
      notes: Array.isArray(i.notes) ? i.notes.slice(0, 5).map((n) => str(n, 300)).filter(Boolean) : [],
    })),
  };
}

export function buildPages({ outDir, apiBase: rawApiBase, referenceJson }) {
  const apiBase = validateApiBase(rawApiBase);
  for (const file of ["app.js", "compare.js"]) {
    const check = spawnSync(process.execPath, ["--check", path.join(SRC, file)], { stdio: "pipe" });
    if (check.status !== 0) {
      throw new Error(`Syntax check gagal: ${file}\n${check.stderr.toString()}`);
    }
  }
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const copied = copyAllowlisted(SRC, outDir);

  writeFileSync(
    path.join(outDir, "config.js"),
    `/* Dibangkitkan oleh scripts/build-pages.mjs. Publik: jangan taruh rahasia di sini. */\n` +
      `window.UFW_CONFIG = Object.freeze({\n  apiBase: ${jsString(apiBase)},\n  deployTarget: "pages",\n});\n`,
  );

  const indexPath = path.join(outDir, "index.html");
  let html = readFileSync(indexPath, "utf8");
  if (/(href|src)="\/(?!\/)/.test(html)) {
    throw new Error("index.html masih memuat path absolut; aset harus relatif agar jalan di subpath Pages");
  }
  const csp = buildCsp(apiBase).replace(/"/g, "&quot;");
  html = html.replace(
    '<meta charset="utf-8">',
    `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${csp}">\n  <meta name="referrer" content="strict-origin-when-cross-origin">`,
  );
  // Histats dimuat lewat protocol-relative URL; di Pages selalu HTTPS.
  html = html.replace(/src="\/\/sstatic1\.histats\.com/g, 'src="https://sstatic1.histats.com');
  writeFileSync(indexPath, html);
  // GitHub Pages menyajikan 404.html untuk path yang tidak ada, jadi reload
  // atau akses langsung ke path apa pun di bawah subpath tetap memuat aplikasi.
  // base href mengarahkan aset relatif ke akar subpath pada path bertingkat.
  const basePath = (process.env.UFW_PAGES_BASE_PATH || "/umrah-fare-watch/").replace(/\/?$/, "/");
  if (!/^\/[A-Za-z0-9._\-/]*\/$/.test(basePath)) {
    throw new Error("UFW_PAGES_BASE_PATH tidak valid");
  }
  const notFound = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <base href="${basePath}">`);
  writeFileSync(path.join(outDir, "404.html"), notFound);
  writeFileSync(path.join(outDir, ".nojekyll"), "");

  // Harga acuan bertanggal (opsional). Tanpa berkas, situs tetap jadi.
  let reference = null;
  if (referenceJson && existsSync(referenceJson)) {
    try {
      reference = sanitizeReference(readFileSync(referenceJson, "utf8"));
      writeFileSync(path.join(outDir, "reference-prices.json"), `${JSON.stringify(reference)}\n`);
    } catch (err) {
      console.warn(`Harga acuan dilewati: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const files = listFiles(outDir);
  for (const file of files) {
    if (FORBIDDEN_NAME.test(path.basename(file))) {
      throw new Error(`Berkas terlarang ikut ter-build: ${file}`);
    }
  }
  return { outDir, apiBase, files, copied, reference };
}

export function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, rel));
    else if (statSync(abs).isFile()) out.push(rel);
  }
  return out.sort();
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const outDir = path.resolve(ROOT, process.argv[2] || "dist-pages");
  try {
    const result = buildPages({ outDir, apiBase: process.env.UFW_API_BASE, referenceJson: process.env.UFW_REFERENCE_JSON });
    console.log(`Pages build: ${result.files.length} berkas di ${outDir}`);
    console.log(result.apiBase ? `apiBase: ${result.apiBase}` : "apiBase kosong: UI akan menampilkan status API belum terhubung");
    console.log(result.reference ? `harga acuan: ${result.reference.items.length} skenario, dicek ${result.reference.generatedAt}` : "harga acuan: tidak ada");
    if (!existsSync(path.join(outDir, "index.html"))) throw new Error("index.html tidak ada");
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
