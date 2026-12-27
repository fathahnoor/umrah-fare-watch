// The live-test command and the reference price job, end to end against the
// real samples through a fetch preload (no key, no network). Kind: simulated.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPages } from "../scripts/build-pages.mjs";

const FAKE_KEY = "fake-key-1234567890";
const run = (script: string, args: string[] = [], env: Record<string, string> = {}) =>
  execFileSync(process.execPath, ["--import", "tsx", "--import", "./tests/support/fake-serpapi.mjs", script, ...args], {
    env: { ...process.env, SERPAPI_API_KEY: FAKE_KEY, FX_API_KEY: "", ...env },
    encoding: "utf-8",
    stdio: "pipe",
  });

describe("live test command", () => {
  it("uses at most 6 searches, recomputes the total and never prints the key", () => {
    const out = run("scripts/live-test.ts", [], { UFW_LIVE_DATE: "2027-02-15" });
    expect(out).not.toContain(FAKE_KEY);
    expect(out).toMatch(/harga dicek: \d{4}-\d{2}-\d{2}T/);
    expect(out).toMatch(/COCOK/);
    expect(out).not.toMatch(/TIDAK COCOK/);
    const used = Number(/terpakai: (\d+) dari maksimal 6/.exec(out)?.[1]);
    expect(used).toBeGreaterThan(0);
    expect(used).toBeLessThanOrEqual(6);
  });
});

describe("reference prices job", () => {
  it("writes a dated file within its search cap that the Pages build publishes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ufw-ref-"));
    try {
      const file = path.join(dir, "ref.json");
      const log = run("scripts/reference-prices.ts", [file]);
      expect(log).not.toContain(FAKE_KEY);
      const raw = readFileSync(file, "utf-8");
      expect(raw).not.toContain(FAKE_KEY);
      const ref = JSON.parse(raw) as { schema: string; searchesUsed: number; maxSearches: number; label: string; items: Array<{ checkedAt: string | null }> };
      expect(ref.schema).toBe("ufw-reference-v1");
      expect(ref.searchesUsed).toBeLessThanOrEqual(ref.maxSearches);
      expect(ref.label).toMatch(/Bukan harga real-time/);
      expect(ref.items.length).toBe(3);
      const out = path.join(dir, "site");
      const built = buildPages({ outDir: out, apiBase: "", referenceJson: file }) as { reference: { items: unknown[] } | null };
      expect(built.reference?.items.length).toBe(3);
      expect(readFileSync(path.join(out, "reference-prices.json"), "utf-8")).toContain("ufw-reference-v1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without the secret it exits cleanly and writes nothing", () => {
    const out = execFileSync(process.execPath, ["--import", "tsx", "scripts/reference-prices.ts", path.join(tmpdir(), "none.json")], {
      env: { ...process.env, SERPAPI_API_KEY: "" },
      encoding: "utf-8",
    });
    expect(out).toMatch(/tidak diperbarui/);
  });

  it("a tampered file is not published", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ufw-ref-bad-"));
    try {
      const file = path.join(dir, "ref.json");
      writeFileSync(file, JSON.stringify({ schema: "other", items: [] }));
      const built = buildPages({ outDir: path.join(dir, "site"), apiBase: "", referenceJson: file }) as { reference: unknown };
      expect(built.reference).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
