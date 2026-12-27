// Test-only preload: answers SerpAPI and the FX source from the real samples
// so scripts can be exercised end to end without a key or network.
import { readFileSync } from "node:fs";
import path from "node:path";

const dir = path.join(process.cwd(), "tests", "fixtures", "serpapi-real");
const load = (n) => readFileSync(path.join(dir, n), "utf-8");
const rt = load("live-flights-rt-2adt.json");
const rtChild = load("live-flights-rt-2adt-1chd.json");
const openjaw = load("live-flights-openjaw-2adt.json");
const madinah = load("slim-hotels-MADINAH.json");
const makkah = load("slim-hotels-MAKKAH.json");
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  const ok = (body) => new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  if (url.hostname === "open.er-api.com") return ok(JSON.stringify({ result: "success", base_code: "USD", rates: { USD: 1, IDR: 16000 } }));
  if (url.hostname !== "serpapi.com") return new Response("blocked in test", { status: 599 });
  if (url.searchParams.get("engine") === "google_flights") {
    if (url.searchParams.get("type") === "3") return ok(openjaw);
    return ok(url.searchParams.get("children") ? rtChild : rt);
  }
  return ok(/madinah/i.test(url.searchParams.get("q") ?? "") ? madinah : makkah);
};
