// Bundle the Cloudflare Worker into one ES module file (dist-worker/worker.js)
// that can be uploaded with wrangler or pasted in the Cloudflare dashboard.
// The bundle must not contain Node-only modules, the Express server, SQLite
// or any secret; the build fails if it does.
// Usage: node scripts/build-worker.mjs [outDir]
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const outDir = path.resolve(process.argv[2] ?? "dist-worker");
mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "worker.js");

await build({
  entryPoints: ["src/worker/index.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["workerd", "worker", "browser"],
  target: "es2022",
  outfile,
  minify: false,
  legalComments: "none",
  logLevel: "warning",
});

const code = readFileSync(outfile, "utf-8");
const forbidden = [
  [/from\s*["']node:/, "a node: import"],
  [/require\(["']node:/, "a node: require"],
  [/["']node:sqlite["']/, "node:sqlite"],
  [/express\(\)/, "the Express server"],
  [/SERPAPI_API_KEY\s*[:=]\s*["'][^"']+["']/, "a hard-coded key"],
];
for (const [pattern, label] of forbidden) {
  if (pattern.test(code)) {
    console.error(`Worker bundle contains ${label}; refusing to ship it.`);
    process.exit(1);
  }
}
writeFileSync(path.join(outDir, "README.txt"), "Isi berkas worker.js ini ditempel di editor Cloudflare Worker. Lihat deploy/cloudflare/PANDUAN.md.\n");
console.log(`Worker bundle: ${path.relative(process.cwd(), outfile)} (${statSync(outfile).size} bytes)`);
