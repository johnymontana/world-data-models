// Check the WebAssembly build against the Python reference and time it.
//
//   cargo build -p wdm-fair --release --target wasm32-unknown-unknown
//   node crates/wdm-fair/js/bench.mjs [path/to/wdm_fair.wasm] [--scenario ssp245] [--runs 20] [--full DIR]
//
// Exits non-zero if the results differ from the golden files by more than
// 1e-10 (relative) or if a full-ensemble run takes longer than 0.5 s.
// With --full DIR, also compares every member, scenario and year with a
// full reference dump made by validation/fair/make_golden.py --full DIR.

import { readFileSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { instantiate } from "./wdm-fair.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const scenarioName = option("scenario", "ssp245");
const runs = Number(option("runs", "20"));
const fullDir = option("full", null);
const wasmPath = args[0] ?? join(repo, "target/wasm32-unknown-unknown/release/wdm_fair.wasm");

const pack = (name) => readFileSync(join(repo, "packs/scenarios", name), "utf8");
const TOLERANCE = 1e-10;
const BUDGET_SECONDS = 0.5;

const fair = await instantiate(readFileSync(wasmPath));
let t0 = performance.now();
const ensemble = fair.createEnsemble(pack("species_configs_properties.csv"), pack("calibrated_constrained_parameters.csv"));
const loadScenario = (name) =>
  ensemble.createScenario({
    emissions: [pack("emissions_historical.csv"), pack(`emissions_${name}.csv`)],
    forcing: pack("forcing_solar_volcanic.csv"),
  });
const scenario = loadScenario(scenarioName);
const setupMs = performance.now() - t0;

// ---- correctness: the committed golden subset -------------------------------

function golden(series) {
  const dir = join(repo, "validation/fair/golden", `fair-${series}`);
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  const files = new Map();
  const array = (run, name) => {
    const entry = index.arrays.find((a) => a.run === run && a.name === name);
    if (!files.has(entry.file)) files.set(entry.file, readFileSync(join(dir, entry.file)));
    const bytes = files.get(entry.file);
    const length = entry.shape.reduce((a, b) => a * b, 1);
    const data = new Float64Array(bytes.buffer.slice(bytes.byteOffset + entry.offset * 8, bytes.byteOffset + (entry.offset + length) * 8));
    return { ...entry, data };
  };
  return { index, array };
}

// Largest |a − b| / max(|a|, |b|), and the largest |a − b| relative to the
// largest magnitude in the array (which does not blow up where a series
// crosses zero).
function maxRelativeError(got, want) {
  let worst = 0;
  let difference = 0;
  let scale = 0;
  for (let i = 0; i < got.length; i++) {
    const a = got[i];
    const b = want[i];
    scale = Math.max(scale, Math.abs(b));
    if (a === b || (Number.isNaN(a) && Number.isNaN(b))) continue;
    const absolute = Math.abs(a - b);
    const error = absolute / Math.max(Math.abs(a), Math.abs(b));
    if (!(error <= worst)) worst = Number.isNaN(error) ? Infinity : error;
    if (!(absolute <= difference)) difference = Number.isNaN(absolute) ? Infinity : absolute;
  }
  maxRelativeError.scaled = scale > 0 ? difference / scale : difference;
  return worst;
}

function compare(series, reference) {
  const g = golden(series);
  const temperature = g.array("deterministic", "temperature");
  const worst = { temperature: 0, forcing_sum: 0, concentration: 0, ocean_heat_content_change: 0, toa_imbalance: 0 };
  temperature.scenarios.forEach((name, si) => {
    const s = loadScenario(name);
    temperature.members.forEach((member, mi) => {
      const out = ensemble.run(s, { members: [member, 1], reference, concentration: true, species: ["CO2", "CH4", "N2O"] });
      const at = si * temperature.members.length + mi;
      const check = (key, got) => {
        const want = g.array("deterministic", key).data;
        worst[key] = Math.max(worst[key], maxRelativeError(got, want.subarray(at * got.length, (at + 1) * got.length)));
      };
      check("temperature", out.temperature);
      check("forcing_sum", out.forcingSum);
      check("concentration", out.concentration);
      check("ocean_heat_content_change", out.oceanHeatContentChange);
      check("toa_imbalance", out.toaImbalance);
    });
    s.free();
  });
  return worst;
}

const show = (worst) =>
  Object.entries(worst)
    .map(([k, v]) => `${k} ${v.toExponential(2)}`)
    .join(", ");
let failed = false;
const v23 = compare("2.3", "2.3");
console.log(`max relative error against Python fair 2.3.0 (golden subset): ${show(v23)}`);
if (Object.values(v23).some((v) => !(v < TOLERANCE))) {
  console.log(`  FAIL: exceeds ${TOLERANCE}`);
  failed = true;
}
// FaIR 2.2's gas cycle amplifies last-bit differences in exp(); the module's
// exp() is not the C library's, so this comparison is reported, not asserted.
const v22 = compare("2.2", "2.2");
console.log(`max relative error against Python fair 2.2.5 (golden subset): ${show(v22)}  (informational)`);

// ---- correctness: a full reference dump, if given ---------------------------

if (fullDir) {
  const index = JSON.parse(readFileSync(join(fullDir, "index.json"), "utf8"));
  const reference = index.reference.fair.startsWith("2.2.") ? "2.2" : "2.3";
  const worst = {};
  const scaled = {};
  const keys = {
    temperature: "temperature",
    forcing_sum: "forcingSum",
    concentration: "concentration",
    ocean_heat_content_change: "oceanHeatContentChange",
    toa_imbalance: "toaImbalance",
    airborne_fraction_co2: "airborneFraction",
  };
  for (const name of index.scenarios) {
    const s = loadScenario(name);
    const out = ensemble.run(s, { reference, concentration: true, species: ["CO2", "CH4", "N2O"] });
    // the airborne fraction is wanted for CO2 alone
    out.airborneFraction = ensemble.run(s, { reference, temperature: false, forcingSum: false, toaImbalance: false, oceanHeatContentChange: false, airborneFraction: true, species: ["CO2"] }).airborneFraction;
    s.free();
    const bytes = readFileSync(join(fullDir, `full_${name}.bin`));
    for (const entry of index.arrays.filter((a) => a.scenarios[0] === name)) {
      const length = entry.shape.reduce((a, b) => a * b, 1);
      const want = new Float64Array(bytes.buffer, bytes.byteOffset + entry.offset * 8, length);
      worst[entry.name] = Math.max(worst[entry.name] ?? 0, maxRelativeError(out[keys[entry.name]], want));
      scaled[entry.name] = Math.max(scaled[entry.name] ?? 0, maxRelativeError.scaled);
    }
  }
  console.log(`against Python fair ${index.reference.fair}, ${ensemble.size} members x ${index.scenarios.length} scenarios:`);
  console.log(`  max relative error: ${show(worst)}`);
  console.log(`  max error relative to the largest value of each array: ${show(scaled)}`);
  // Element by element, series that cross zero (forcing in volcanic years,
  // the energy imbalance) have unbounded relative error for any rounding
  // difference, so they are held to the scaled measure here.
  const strict = ["temperature", "concentration", "ocean_heat_content_change", "airborne_fraction_co2"];
  const ok = strict.every((k) => worst[k] < TOLERANCE) && Object.values(scaled).every((v) => v < TOLERANCE);
  if (reference === "2.3" && !ok) {
    console.log(`  FAIL: exceeds ${TOLERANCE}`);
    failed = true;
  }
}

// ---- timing ---------------------------------------------------------------------

const timeRuns = (options) => {
  const times = [];
  for (let i = 0; i < runs; i++) {
    t0 = performance.now();
    const out = ensemble.run(scenario, { copy: false, ...options });
    times.push(performance.now() - t0);
    out.free();
  }
  times.sort((a, b) => a - b);
  return { best: times[0], median: times[Math.floor(times.length / 2)] };
};
const base = timeRuns({});
const rich = timeRuns({ speciesForcing: true, concentration: true, airborneEmissions: true, species: ["CO2", "CH4", "N2O"] });
const noisy = timeRuns({ stochastic: true });
const steps = ensemble.size * (scenario.timebounds - 1);
const cpu = cpus()[0];
console.log(`machine: ${cpu ? cpu.model : "unknown CPU"}, ${cpus().length} logical cores; Node ${process.version}`);
console.log(`module: ${statSync(wasmPath).size} bytes; memory after runs: ${(fair.memoryBytes / 1048576).toFixed(1)} MiB`);
console.log(`setup (parse ${ensemble.size} members, ${ensemble.species.length} species, one scenario): ${setupMs.toFixed(1)} ms`);
console.log(`${scenarioName}, ${ensemble.size} members x ${scenario.timebounds - 1} years, one thread, ${runs} runs:`);
const line = (label, t) =>
  console.log(`  ${label.padEnd(38)} median ${t.median.toFixed(1)} ms, best ${t.best.toFixed(1)} ms (${((t.median * 1e6) / steps).toFixed(0)} ns per member-year)`);
line("climate outputs", base);
line("+ CO2, CH4, N2O per-species outputs", rich);
line("climate outputs, stochastic", noisy);
if (!(rich.median / 1000 < BUDGET_SECONDS)) {
  console.log(`  FAIL: slower than the ${BUDGET_SECONDS} s budget`);
  failed = true;
}
scenario.free();
ensemble.free();
process.exit(failed ? 1 : 0);
