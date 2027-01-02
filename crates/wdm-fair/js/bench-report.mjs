// The budget and the conditions for accepting a measurement are in docs/performance.md.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, cpus, loadavg, release, totalmem, type } from "node:os";
import { dirname, join, resolve } from "node:path/posix";

export const BUDGET_MS = 500;

export function parseLimit(value) {
  const limit = Number(value);
  if (!(limit > 0 && limit <= BUDGET_MS)) throw new Error(`--limit-ms must be positive and at most ${BUDGET_MS}`);
  return limit;
}

function read(path) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

// A cgroup can restrict CPU time even when more cores are visible. Check the
// process's group and its parents, keeping fractional limits.
export function effectiveCores(available, readText = read) {
  let cores = available;
  for (const line of readText("/proc/self/cgroup").split("\n")) {
    const [, controllers, path] = line.match(/^\d+:([^:]*):(\/.*)$/) ?? [];
    if (!path || (controllers && !controllers.split(",").includes("cpu"))) continue;
    const root = controllers ? "/sys/fs/cgroup/cpu" : "/sys/fs/cgroup";
    for (let dir = join(root, resolve(path)); dir.startsWith(root); dir = dirname(dir)) {
      const [quota, period] = controllers
        ? [readText(join(dir, "cpu.cfs_quota_us")), readText(join(dir, "cpu.cfs_period_us"))]
        : readText(join(dir, "cpu.max")).split(/\s+/);
      if (quota > 0 && period > 0) cores = Math.min(cores, quota / period);
    }
  }
  return cores;
}

export function machine(repo) {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" });
  const changes = spawnSync("git", ["diff", "--quiet", "HEAD", "--"], { cwd: repo });
  const cores = cpus();
  const available = availableParallelism();
  return {
    date: new Date().toISOString(),
    commit: git.status === 0 ? git.stdout.trim() : null,
    trackedFilesClean: changes.status === 0,
    processor: cores[0]?.model ?? null,
    logicalCores: cores.length,
    availableParallelism: available,
    effectiveCores: process.platform === "linux" ? effectiveCores(available) : available,
    memoryBytes: totalmem(),
    os: `${type()} ${release()} ${process.arch}`,
    node: process.version,
  };
}

// Node returns dummy zeroes on Windows.
export const load = () => process.platform === "win32" ? null : loadavg();

export function loadStatus(before, after, cores) {
  const accepted = [before, after].every((sample) => Number.isFinite(sample?.[0]) && sample[0] >= 0 && sample[0] <= cores);
  return accepted ? "accepted" : "shared/inconclusive";
}

export function report(context, samples, limitMs) {
  const steps = context.members * context.years;
  const timings = {};
  for (const [name, values] of Object.entries(samples)) {
    const times = values.toSorted((a, b) => a - b);
    // The native benchmark and the original JS benchmark use the upper middle.
    const medianMs = times[Math.floor(times.length / 2)];
    timings[name] = { minMs: times[0], medianMs, maxMs: times.at(-1), nsPerMemberYear: medianMs * 1e6 / steps };
  }
  const status = timings.perSpecies.medianMs < limitMs ? "met" : "missed";
  return {
    ...context,
    loadStatus: loadStatus(context.loadBefore, context.loadAfter, context.effectiveCores),
    timings,
    budget: { limitMs, status },
  };
}
