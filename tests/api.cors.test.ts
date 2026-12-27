// CORS untuk frontend GitHub Pages: hanya origin persis dari
// CORS_ALLOWED_ORIGINS yang boleh memanggil API lintas origin.
import { beforeEach, describe, expect, it } from "vitest";
import { resetRateLimits } from "../src/api/rateLimit.js";
import { parseOriginList } from "../src/config.js";
import { withCorsServer } from "./helpers.js";

const PAGES_ORIGIN = "https://fathahnoor.github.io";

beforeEach(() => resetRateLimits());

describe("parseOriginList", () => {
  it("menerima origin https persis dan localhost, menolak wildcard, http publik, dan path", () => {
    expect(
      parseOriginList(
        "https://fathahnoor.github.io, http://localhost:4173, *, http://evil.example, https://a.example/path, https://u:p@b.example, bukan-url",
      ),
    ).toEqual(["https://fathahnoor.github.io", "http://localhost:4173"]);
    expect(parseOriginList(undefined)).toEqual([]);
    expect(parseOriginList("")).toEqual([]);
  });
});

describe("CORS API", () => {
  it("preflight dari origin Pages yang diizinkan mendapat 204 dan header minimum", async () => {
    await withCorsServer(async (base) => {
      const res = await fetch(`${base}/api/search/trip`, {
        method: "OPTIONS",
        headers: {
          Origin: PAGES_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe(PAGES_ORIGIN);
      expect(res.headers.get("access-control-allow-headers")).toContain("X-Session-Token");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(res.headers.get("vary")).toContain("Origin");
    });
  });

  it("preflight dari origin lain ditolak 403 tanpa header CORS", async () => {
    await withCorsServer(async (base) => {
      const res = await fetch(`${base}/api/search/trip`, {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  it("GET dari origin diizinkan diberi ACAO, origin lain tidak, tanpa Origin tetap jalan (kompatibel server lama)", async () => {
    await withCorsServer(async (base) => {
      const ok = await fetch(`${base}/api/health`, { headers: { Origin: PAGES_ORIGIN } });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("access-control-allow-origin")).toBe(PAGES_ORIGIN);
      const other = await fetch(`${base}/api/health`, { headers: { Origin: "https://evil.example" } });
      expect(other.headers.get("access-control-allow-origin")).toBeNull();
      const same = await fetch(`${base}/api/health`);
      expect(same.status).toBe(200);
      expect(same.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  it("tanpa CORS_ALLOWED_ORIGINS tidak ada origin lintas yang diizinkan (default aman)", async () => {
    await withCorsServer(async (base) => {
      const res = await fetch(`${base}/api/health`, { headers: { Origin: PAGES_ORIGIN } });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }, "");
  });

  it("server lama tetap menyajikan UI dengan aset relatif dan config.js same-origin", async () => {
    await withCorsServer(async (base) => {
      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain('src="./config.js"');
      expect(html).toContain('href="./styles.css"');
      const cfg = await fetch(`${base}/config.js`);
      expect(cfg.status).toBe(200);
      expect(await cfg.text()).toContain('apiBase: ""');
      const compareRes = await fetch(`${base}/compare.js`);
      expect(compareRes.status).toBe(200);
      await compareRes.arrayBuffer();
      const appRes = await fetch(`${base}/app.js`);
      expect(appRes.status).toBe(200);
      await appRes.arrayBuffer();
    });
  });
});
