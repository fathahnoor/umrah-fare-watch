import { defineConfig } from "vitest/config";

// Stable on busy Windows laptops and CI: a bounded number of workers and
// timeouts that tolerate a slow machine without hiding a real hang.
const workers = Number.parseInt(process.env.UFW_TEST_WORKERS ?? "", 10);

export default defineConfig({
  test: {
    setupFiles: ["tests/setup.ts"],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    teardownTimeout: 10_000,
    pool: "forks",
    poolOptions: {
      forks: {
        maxForks: Number.isFinite(workers) && workers > 0 ? workers : 4,
        minForks: 1,
      },
    },
  },
});
