/**
 * Runs the test suite in two phases against PostgreSQL:
 *  1. every test file in parallel, except the throughput benchmarks;
 *  2. the throughput benchmarks one file at a time.
 *
 * The benchmarks assert wall-clock throughput, so running them alongside the rest of
 * the suite (all sharing one PostgreSQL) makes them fail on contention, not regressions.
 */
import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";

const SUITES = [
  "packages/core/test/*.test.ts",
  "projects/project1-switch/test/*.test.ts",
  "projects/project2-gateway/test/*.test.ts",
  "projects/project3-consumer-app/test/*.test.ts",
  "projects/project4-mandates/test/*.test.ts",
];

/** Test files that assert throughput or latency; run serially after everything else. */
export const BENCHMARKS = [
  "projects/project1-switch/test/day06-reconciliation-and-admin.test.ts",
  "projects/project2-gateway/test/day14-milestone2-benchmark.test.ts",
  "projects/project4-mandates/test/day28-milestone4-10k-benchmark.test.ts",
];

const mode = process.argv[2] ?? "all"; // all | unit | bench
const all = SUITES.flatMap((p) => globSync(p)).sort();
for (const b of BENCHMARKS) {
  if (!all.includes(b)) throw new Error(`benchmark file not found: ${b}`);
}
const unit = all.filter((f) => !BENCHMARKS.includes(f));

function run(label: string, args: string[]): number {
  console.log(`\n▶ ${label}`);
  const r = spawnSync(process.execPath, ["--test", ...args], { stdio: "inherit" });
  return r.status ?? 1;
}

const statuses: number[] = [];
if (mode === "all" || mode === "unit") statuses.push(run("tests (parallel)", unit));
if (mode === "all" || mode === "bench")
  statuses.push(run("benchmarks (serial)", ["--test-concurrency=1", ...BENCHMARKS]));
process.exit(statuses.find((s) => s !== 0) ?? 0);
