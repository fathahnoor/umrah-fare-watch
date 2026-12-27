// M9 release gate: runs every check in order and fails fast. Mirrors the
// acceptance gate contract in 09_ACCEPTANCE_TESTS.md and 12_HANDOFF_TO_FREEBUFF.md.
// Usage: npm run release-gate
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SPEC_VALIDATOR = path.join(ROOT, "umrah-fare-watch-spec", "tools", "validate-spec.ps1");

const STEPS: Array<{ name: string; command: string; env?: Record<string, string> }> = [
  { name: "Typecheck", command: "npx tsc --noEmit" },
  { name: "Lint", command: "npm run lint" },
  // Two workers keep a busy laptop from pushing tests past their timeout.
  { name: "Tests", command: "npx vitest run", env: { UFW_TEST_WORKERS: process.env.UFW_TEST_WORKERS ?? "2" } },
  { name: "Build", command: "npm run build" },
  { name: "Smoke (mock, no credentials)", command: "npm run smoke" },
  { name: "Pages build (static, isolated)", command: "node scripts/build-pages.mjs dist-pages" },
  { name: "Worker bundle (Cloudflare)", command: "node scripts/build-worker.mjs dist-worker" },
];
const TOTAL = STEPS.length + 1;

console.log("=== Release gate ===\n");
const started = Date.now();
let failed = false;

for (let i = 0; i < STEPS.length; i += 1) {
  const step = STEPS[i] as (typeof STEPS)[number];
  process.stdout.write(`[${i + 1}/${TOTAL}] ${step.name}... `);
  try {
    execFileSync(step.command, {
      cwd: ROOT,
      stdio: "pipe",
      encoding: "utf-8",
      shell: true,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...(step.env ?? {}) },
    });
    console.log("PASS");
  } catch (error) {
    console.log("FAIL");
    // Show what failed instead of a bare FAIL.
    const e = error as { stdout?: string; stderr?: string; message?: string };
    const out = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim() || (e.message ?? "");
    const lines = out.split(/\r?\n/);
    console.log(`--- keluaran ${step.name} (${Math.min(lines.length, 120)} baris terakhir) ---`);
    console.log(lines.slice(-120).join("\n"));
    console.log("--- akhir keluaran ---");
    failed = true;
    break;
  }
}

process.stdout.write(`[${TOTAL}/${TOTAL}] Spec validator... `);
// The validator is a PowerShell script. Try Windows PowerShell, then pwsh
// (PowerShell 7 on Linux/macOS). When neither exists the step is reported
// as SKIPPED and fails the gate unless RELEASE_GATE_ALLOW_NO_POWERSHELL=1 is
// set explicitly, so a missing validator is never mistaken for a pass.
function findPowerShell(): string | null {
  for (const bin of ["powershell", "pwsh"]) {
    try {
      execFileSync(bin, ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore" });
      return bin;
    } catch {
      // not available
    }
  }
  return null;
}
const shell = existsSync(SPEC_VALIDATOR) ? findPowerShell() : null;
if (!existsSync(SPEC_VALIDATOR)) {
  console.log(`FAIL (validator not found: ${SPEC_VALIDATOR})`);
  failed = true;
} else if (shell == null) {
  const allow = process.env.RELEASE_GATE_ALLOW_NO_POWERSHELL === "1";
  console.log(`SKIPPED (PowerShell tidak tersedia di host ini${allow ? ", diizinkan lewat RELEASE_GATE_ALLOW_NO_POWERSHELL=1" : ""})`);
  if (!allow) {
    failed = true;
  }
} else {
  try {
    execFileSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SPEC_VALIDATOR], {
      cwd: ROOT,
      stdio: "pipe",
      encoding: "utf-8",
    });
    console.log("PASS");
  } catch {
    console.log("FAIL");
    failed = true;
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\nRelease gate: ${failed ? "FAILED" : "PASSED"} in ${seconds}s`);
process.exit(failed ? 1 : 0);
