/// <reference lib="dom" />
// Page behaviour in a simulated browser (happy-dom): Pages without an API,
// the Cloudflare Worker with fewer features, and dated reference prices.
// Kind: simulated. Layout width (360 px) is not measurable here.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

const PUB = path.join(process.cwd(), "src", "ui", "public");
const html = readFileSync(path.join(PUB, "index.html"), "utf-8")
  .replace(/<script[^>]*src="\.\/(config|compare|app)\.js"[^>]*><\/script>/g, "")
  .replace(/<noscript>[\s\S]*?<\/noscript>/g, "");
const compareJs = readFileSync(path.join(PUB, "compare.js"), "utf-8");
const appJs = readFileSync(path.join(PUB, "app.js"), "utf-8");

const REFERENCE = {
  schema: "ufw-reference-v1",
  label: "Harga acuan",
  generatedAt: "2026-12-28T00:30:00Z",
  source: "Google Flights dan Google Hotels lewat SerpAPI",
  searchesUsed: 8,
  maxSearches: 12,
  items: [
    {
      id: "cgk-45",
      label: "Jakarta, sekitar 6 minggu lagi",
      origin: "CGK",
      departureDate: "2027-02-10",
      travellers: { adults: 2, children: 0, rooms: 1 },
      nights: { makkah: 5, madinah: 4 },
      pattern: "ROUNDTRIP_JED",
      checkedAt: "2026-12-28T00:31:00Z",
      status: "SEMENTARA",
      totalIdrMinor: 35_696_000,
      perPersonIdrMinor: 17_848_000,
      parts: { flight: 24_496_000, makkah: 8_000_000, madinah: 3_200_000 },
      airline: "Etihad",
      makkahHotel: null,
      madinahHotel: null,
      notes: ["Sumber tidak menyebut apakah harga hotel Makkah sudah termasuk pajak dan biaya"],
    },
  ],
};

async function page(config: { apiBase: string; deployTarget: string }, api: (url: string) => unknown | null) {
  const window = new Window({ url: "https://fathahnoor.github.io/umrah-fare-watch/", settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  const w = window as unknown as Record<string, unknown> & { document: Document };
  w.UFW_CONFIG = config;
  w.fetch = async (input: string) => {
    const url = String(input);
    if (url.endsWith("reference-prices.json")) {
      return new window.Response(JSON.stringify(REFERENCE), { status: 200 });
    }
    const body = api(url);
    if (body == null) return new window.Response("{}", { status: 404 });
    return new window.Response(JSON.stringify(body), { status: 200 });
  };
  window.document.write(html);
  window.eval(compareJs);
  // Test-only handle on the page's render function; the shipped file is unchanged.
  window.eval(`${appJs}\nwindow.__ufwRenderResults = renderResults;`);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await new Promise((r) => setTimeout(r, 50));
  await window.happyDOM.waitUntilComplete();
  return { window, doc: window.document as unknown as Document };
}

describe("GitHub Pages without an API", () => {
  it("shows the real state, turns search off and never says 'try again'", async () => {
    const { doc, window } = await page({ apiBase: "", deployTarget: "pages" }, () => null);
    const status = doc.getElementById("api-status") as HTMLElement;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toMatch(/belum aktif/);
    expect((doc.getElementById("submitBtn") as HTMLButtonElement).disabled).toBe(true);
    expect((doc.getElementById("calendarBtn2") as HTMLButtonElement).disabled).toBe(true);
    const line = doc.querySelector(".provider-line")?.textContent ?? "";
    expect(line).not.toMatch(/Memeriksa|Memuat/);
    const cal = doc.getElementById("calendar-status")?.textContent ?? "";
    expect(cal).not.toMatch(/coba lagi/i);
    expect(cal).toMatch(/belum aktif/);
    const body = doc.body.textContent ?? "";
    expect(body).not.toMatch(/mode demo/i);
    await window.happyDOM.close();
  });

  it("shows dated reference prices and never calls them real-time", async () => {
    const { doc, window } = await page({ apiBase: "", deployTarget: "pages" }, () => null);
    const sec = doc.getElementById("acuan") as HTMLElement;
    expect(sec.hidden).toBe(false);
    const text = sec.textContent ?? "";
    expect(text).toMatch(/Harga acuan, dicek pada/);
    expect(text).toMatch(/bukan harga real-time/);
    expect(text).not.toMatch(/(?<!bukan harga )real-time/i);
    await window.happyDOM.close();
  });
});

describe("Pages with the Cloudflare Worker API", () => {
  it("hides account and watchlist features the Worker does not have", async () => {
    const { doc, window } = await page({ apiBase: "https://ufw.example.workers.dev", deployTarget: "pages" }, (url) => {
      if (url.endsWith("/api/health")) {
        return { ok: true, mode: "LIVE", capabilities: { search: true, calendar: true, accounts: false, watchlist: false, alerts: false, coverageCalendar: false, handoff: false } };
      }
      if (url.endsWith("/api/providers/health")) return { providers: [{ id: "serpapi-flights", mode: "LIVE", enabled: true }], live: true };
      if (url.endsWith("/api/quota")) return { live: true, visitorDailyLimit: 10, cacheMinutes: 360, today: { used: 4, limit: 20, left: 16 }, month: { used: 4, limit: 190, left: 186 } };
      return null;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect((doc.getElementById("auth-box") as HTMLElement).hidden).toBe(true);
    expect(doc.getElementById("watchlist-status")?.textContent).toMatch(/server lengkap/);
    expect(doc.getElementById("quota-line")?.textContent).toMatch(/Sisa jatah harga live hari ini: 16/);
    expect((doc.getElementById("submitBtn") as HTMLButtonElement).disabled).toBe(false);
    expect(doc.querySelector(".provider-line")?.textContent).toMatch(/Google Flights/);
    await window.happyDOM.close();
  });
});

describe("result cards in everyday language", () => {
  it("no technical labels, and route types are compared after hotels", async () => {
    const { createTestContext, baseInput, TEST_NOW } = await import("./helpers.js");
    const ctx = createTestContext();
    const out = await ctx.service.searchTrip(
      baseInput({ patterns: ["ROUNDTRIP_JED", "ROUNDTRIP_MED", "OPENJAW_JED_MED", "OPENJAW_MED_JED"], departureEnd: "2029-12-01" }),
      TEST_NOW,
    );
    if (!out.ok) throw new Error("search failed");
    const { doc, window } = await page({ apiBase: "https://api.example.id", deployTarget: "pages" }, () => null);
    (window as unknown as { __ufwRenderResults: (d: unknown, o: unknown) => void }).__ufwRenderResults(out.response, { noScroll: true });
    for (const btn of Array.from(doc.querySelectorAll("[data-toggle-detail]"))) (btn as HTMLElement).click();
    const text = doc.getElementById("results")?.textContent ?? "";
    expect(text).toMatch(/Beda bandara, setelah hotel dihitung/);
    for (const word of ["ROUNDTRIP", "OPENJAW", "LIVE_VERIFIED", "ROOM_ONLY", "straight_line", "Not included", "frontier", "COMPLETE"]) {
      expect(text).not.toContain(word);
    }
    expect(text).toMatch(/garis lurus/);
    await window.happyDOM.close();
  });
});
