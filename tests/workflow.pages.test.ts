// The Pages workflow reads repository secrets and deploys: only main may run it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const yml = readFileSync(".github/workflows/pages.yml", "utf-8").replace(/\r\n/g, "\n");

describe("Pages workflow", () => {
  it("builds with secrets and deploys only from main, never for pull requests", () => {
    expect(yml).toContain("jobs:\n  build:\n");
    expect(yml).toMatch(/\n {2}build:\n(?: {4}#.*\n)* {4}if: github\.ref == 'refs\/heads\/main'\n/);
    expect(yml).toMatch(/\n {2}deploy:\n {4}needs: build\n/);
    expect(yml).not.toMatch(/^ {2}pull_request/m);
  });

  it("does not hand out the Worker bundle while its quota counters are unsafe", () => {
    expect(yml).not.toMatch(/worker-bundle|build:worker|dist-worker/);
  });

  it("credits the keyless exchange rate source, as its terms require", () => {
    const html = readFileSync("src/ui/public/index.html", "utf-8");
    expect(html).toMatch(/<a href="https:\/\/www\.exchangerate-api\.com"[^>]*>Rates By Exchange Rate API<\/a>/);
  });
});
