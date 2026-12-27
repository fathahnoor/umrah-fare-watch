// Scheduled reference prices (GitHub Actions). Reads the key only from the
// SERPAPI_API_KEY environment variable (a repository secret). Without it the
// script exits 0 and writes nothing, so the Pages build keeps going.
// Usage: tsx scripts/reference-prices.ts <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { buildConfig } from "../src/configCore.js";
import { buildReferencePrices, type ReferenceRoutesFile } from "../src/reference/referencePrices.js";

const out = process.argv[2] ?? "reference-prices.json";
const key = process.env.SERPAPI_API_KEY ?? "";
if (key.trim() === "") {
  console.log("SERPAPI_API_KEY tidak ada: harga acuan tidak diperbarui, penerbitan situs tetap jalan.");
  process.exit(0);
}
const routes = JSON.parse(readFileSync("reference/routes.json", "utf-8")) as ReferenceRoutesFile;
const config = buildConfig({
  SERPAPI_API_KEY: key,
  REAL_PROVIDERS_ENABLED: "true",
  MOCK_MODE: "false",
  FX_API_KEY: process.env.FX_API_KEY,
});
const now = new Date();
const file = await buildReferencePrices(routes, config, now);
const text = JSON.stringify(file, null, 2);
if (text.includes(key)) {
  console.error("Hasil memuat kunci; tidak ditulis.");
  process.exit(1);
}
writeFileSync(out, `${text}\n`);
console.log(`Harga acuan: ${file.items.length} skenario, ${file.searchesUsed} dari ${file.maxSearches} pencarian, ${file.generatedAt}`);
for (const item of file.items) {
  console.log(`- ${item.id}: ${item.status} ${item.totalIdrMinor ?? "-"} IDR (dicek ${item.checkedAt ?? "-"})`);
}
