// Synthetic inputs only. No benchmark or model runs in these tests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BUDGET_MS, effectiveCores, loadStatus, parseLimit, report } from "./bench-report.mjs";

const context = {
  members: 10, years: 100, runs: 20, validationPassed: true,
  loadBefore: [2, 3, 4], loadAfter: [1, 2, 3], effectiveCores: 2,
};
const samples = {
  climate: Array(20).fill(100),
  perSpecies: Array.from({ length: 20 }, (_, i) => 509 - i),
  stochastic: Array(20).fill(700),
};

test("the upper middle of 20 per-species runs must be strictly under 500 ms", () => {
  const result = JSON.parse(JSON.stringify(report(context, samples, BUDGET_MS)));
  assert.deepEqual(result.budget, { limitMs: 500, status: "missed" });
  assert.deepEqual(result.timings.perSpecies, { minMs: 490, medianMs: 500, maxMs: 509, nsPerMemberYear: 500000 });
  assert.equal(result.timings.climate.medianMs, 100);
  assert.equal(result.timings.stochastic.medianMs, 700);
  assert.equal(result.loadStatus, "accepted");
});

test("a lower demonstration limit shows a miss without losing the timings", () => {
  const fast = { ...samples, perSpecies: Array(20).fill(499.999) };
  const result = report(context, fast, BUDGET_MS);
  assert.deepEqual(result.budget, { limitMs: 500, status: "met" });
  const demo = JSON.parse(JSON.stringify(report(context, fast, parseLimit("1"))));
  assert.deepEqual(demo.budget, { limitMs: 1, status: "missed" });
  assert.deepEqual(demo.timings, result.timings);
  for (const value of [undefined, "NaN", "Infinity", "0", "-1", "500.01"]) {
    assert.throws(() => parseLimit(value), /--limit-ms/);
  }
});

test("an unavailable or high one-minute load at either end rules out a reference run", () => {
  for (const unavailable of [null, [NaN], [2.01, 0, 0]]) {
    assert.equal(loadStatus([0], unavailable, 2), "shared/inconclusive");
    assert.equal(loadStatus(unavailable, [0], 2), "shared/inconclusive");
  }
});

test("CPU capacity respects both available cores and Linux cgroup limits", () => {
  const files = {
    "/proc/self/cgroup": "0::/team/test",
    "/sys/fs/cgroup/team/test/cpu.max": "max 100000",
    "/sys/fs/cgroup/team/cpu.max": "150000 100000",
    "/sys/fs/cgroup/cpu.max": "400000 100000",
  };
  const read = (path) => files[path] ?? "";
  assert.equal(effectiveCores(8, read), 1.5);
  assert.equal(effectiveCores(1, read), 1);
  files["/proc/self/cgroup"] = "0::/";
  assert.equal(effectiveCores(8, read), 4);
  files["/proc/self/cgroup"] = "2:cpu,cpuacct:/";
  files["/sys/fs/cgroup/cpu/cpu.cfs_quota_us"] = "100000";
  files["/sys/fs/cgroup/cpu/cpu.cfs_period_us"] = "50000";
  assert.equal(effectiveCores(8, read), 2);
  assert.equal(effectiveCores(8, () => ""), 8);
});
