// GitHub Pages: build statis terisolasi, subpath /umrah-fare-watch/, reload,
// akses langsung, aset relatif, dan alur vertikal Pages ke API (simulasi
// dengan provider mock; BUKAN bukti data live).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
// @ts-expect-error plain ESM script without type declarations
import { buildPages, buildCsp, validateApiBase } from "../scripts/build-pages.mjs";
// @ts-expect-error plain ESM script without type declarations
import { createPagesServer } from "../scripts/preview-pages.mjs";
import { addDays, todayLocalDate } from "../src/domain/dates.js";
import { TEST_NOW, withCorsServer } from "./helpers.js";

const API = "https://api.umrah.example";
let outDir: string;
let server: Server;
let pagesBase: string;

beforeAll(async () => {
  outDir = mkdtempSync(path.join(tmpdir(), "ufw-pages-"));
  buildPages({ outDir, apiBase: API });
  server = createPagesServer({ root: outDir });
  server.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  pagesBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}/umrah-fare-watch/`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(outDir, { recursive: true, force: true });
});

describe("build Pages terisolasi", () => {
  it("hanya berisi aset frontend, tanpa sumber server, env, log, atau database", () => {
    const { files } = buildPages({ outDir, apiBase: API });
    expect(files).toEqual([".nojekyll", "404.html", "app.js", "compare.js", "config.js", "icon.png", "index.html", "styles.css"]);
    expect(files.some((f: string) => /\.(ts|db|sqlite|log)$|^\.env/.test(f))).toBe(false);
  });

  it("config.js memuat apiBase HTTPS dan target pages, tanpa rahasia", () => {
    const cfg = readFileSync(path.join(outDir, "config.js"), "utf8");
    expect(cfg).toContain(`apiBase: "${API}"`);
    expect(cfg).toContain('deployTarget: "pages"');
    expect(cfg).not.toMatch(/key|token|secret/i);
  });

  it("CSP Pages membatasi connect-src ke origin API", () => {
    const html = readFileSync(path.join(outDir, "index.html"), "utf8");
    expect(html).toContain("Content-Security-Policy");
    expect(buildCsp(API)).toContain(`connect-src 'self' ${API} https://*.histats.com`);
    expect(buildCsp("")).not.toContain("api.umrah.example");
  });

  it("menolak apiBase yang tidak aman", () => {
    expect(() => validateApiBase("http://api.example")).toThrow(/HTTPS/);
    expect(() => validateApiBase("https://u:p@api.example")).toThrow();
    expect(() => validateApiBase("https://api.example/?key=1")).toThrow();
    expect(() => validateApiBase("bukan url")).toThrow();
    expect(validateApiBase("")).toBe("");
    expect(validateApiBase("https://api.example/v1/")).toBe("https://api.example/v1");
  });

  it("tanpa UFW_API_BASE build tetap jadi dan apiBase kosong", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ufw-pages-empty-"));
    try {
      const result = buildPages({ outDir: dir, apiBase: undefined });
      expect(result.apiBase).toBe("");
      expect(readFileSync(path.join(dir, "config.js"), "utf8")).toContain('apiBase: ""');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("subpath GitHub Pages /umrah-fare-watch/", () => {
  it("akses langsung index dan semua aset relatif berhasil", async () => {
    const res = await fetch(pagesBase);
    expect(res.status).toBe(200);
    const html = await res.text();
    const refs = [...html.matchAll(/(?:href|src)="(\.\/[^"#]*)"/g)].map((m) => m[1]).filter((r) => r !== "./");
    expect(refs).toEqual(expect.arrayContaining(["./icon.png", "./styles.css", "./config.js", "./compare.js", "./app.js"]));
    for (const ref of refs) {
      const asset = await fetch(new URL(ref as string, pagesBase));
      expect(asset.status, ref).toBe(200);
    }
    expect(html).not.toMatch(/(href|src)="\/(?!\/)/);
  });

  it("reload pada path dalam memakai 404.html berisi aplikasi dengan base href subpath", async () => {
    const res = await fetch(new URL("bandingkan/rombongan", pagesBase));
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('<base href="/umrah-fare-watch/">');
    expect(html).toContain('src="./app.js"');
  });

  it("tanpa garis miring akhir dialihkan ke subpath", async () => {
    const res = await fetch(pagesBase.replace(/\/$/, ""), { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/umrah-fare-watch/");
  });

  it("app.js tidak memakai path /api absolut sehingga tidak jatuh ke origin github.io", () => {
    const app = readFileSync(path.join(outDir, "app.js"), "utf8");
    expect(app).not.toMatch(/fetch\(\s*["`]\/api/);
  });
});

function loadAppRuntime(config: Record<string, unknown>) {
  const code = readFileSync(path.resolve("src/ui/public/app.js"), "utf8");
  const context = vm.createContext({
    window: { UFW_CONFIG: config },
    document: { addEventListener: () => undefined, querySelector: () => null },
    URL,
    console,
  });
  vm.runInContext(code, context);
  return {
    configured: vm.runInContext("API_CONFIGURED", context) as boolean,
    apiUrl: (p: string) => vm.runInContext(`apiUrl(${JSON.stringify(p)})`, context) as string,
    normalize: (v: unknown) => vm.runInContext(`normalizeApiBase(${JSON.stringify(v)})`, context) as string | null,
  };
}

describe("konfigurasi base URL di browser", () => {
  it("server lama: apiBase kosong berarti same-origin", () => {
    const rt = loadAppRuntime({ apiBase: "", deployTarget: "server" });
    expect(rt.configured).toBe(true);
    expect(rt.apiUrl("/api/health")).toBe("/api/health");
  });

  it("Pages dengan apiBase HTTPS memanggil API tepercaya", () => {
    const rt = loadAppRuntime({ apiBase: `${API}/`, deployTarget: "pages" });
    expect(rt.configured).toBe(true);
    expect(rt.apiUrl("/api/search/trip")).toBe(`${API}/api/search/trip`);
  });

  it("Pages tanpa apiBase atau dengan http publik tidak memanggil apa pun (offline aman)", () => {
    for (const apiBase of ["", "http://api.example", "javascript:alert(1)"]) {
      const rt = loadAppRuntime({ apiBase, deployTarget: "pages" });
      expect(rt.configured).toBe(false);
      expect(() => rt.apiUrl("/api/health")).toThrow(/API_NOT_CONFIGURED/);
    }
    expect(loadAppRuntime({ apiBase: "" }).normalize("https://u:p@x.example")).toBeNull();
  });
});

describe("alur vertikal Pages ke API (SIMULASI, provider mock)", () => {
  it("CGK ke JED dengan hotel Makkah dan Madinah di tanggal masa depan, total dihitung ulang", async () => {
    await withCorsServer(async (apiBase) => {
      const pagesOrigin = "https://fathahnoor.github.io";
      const start = addDays(todayLocalDate(TEST_NOW), 60);
      const body = {
        origins: ["CGK"],
        departureStart: start,
        departureEnd: start,
        adults: 2,
        childrenAges: [],
        rooms: 1,
        makkahNights: 5,
        madinahNights: 4,
        patterns: ["ROUNDTRIP_JED"],
        cityOrder: "AUTO",
        cabin: "economy",
        makkahRadiusKm: 5,
        madinahRadiusKm: 5,
        freeCancellationOnly: false,
        currency: "IDR",
      };
      const res = await fetch(`${apiBase}/api/search/trip`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: pagesOrigin },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(pagesOrigin);
      const data = (await res.json()) as any;
      expect(data.activeProviders.every((p: { mode: string }) => p.mode === "MOCK")).toBe(true);
      const plan = data.results[0];
      expect(plan).toBeTruthy();
      expect(plan.flight.airports.origin).toBe("CGK");
      expect(plan.flight.airports.outbound).toBe("JED");
      expect(plan.makkahHotel).toBeTruthy();
      expect(plan.madinahHotel).toBeTruthy();
      const { flight, makkah, madinah } = plan.subtotals;
      expect(flight + makkah + madinah).toBe(plan.tripTotalIdrMinor);
      expect(plan.perPersonEquivalentIdrMinor).toBe(Math.round(plan.tripTotalIdrMinor / 2));
    }, "https://fathahnoor.github.io");
  });
});
