// Tests of the JavaScript wrapper against the real module and scenario pack:
// what it does with its memory and with bad arguments. The numbers are
// checked by bench.mjs.
//
//   cargo build -p wdm-fair --release --target wasm32-unknown-unknown
//   node --test crates/wdm-fair/js/wdm-fair.test.mjs
//
// WDM_FAIR_WASM names another build of the module to test.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Output, instantiate } from "./wdm-fair.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const wasm = await WebAssembly.compile(
  readFileSync(process.env.WDM_FAIR_WASM ?? join(repo, "target/wasm32-unknown-unknown/release/wdm_fair.wasm")),
);
const pack = (name) => readFileSync(join(repo, "packs/scenarios", name), "utf8");
const SPECIES = pack("species_configs_properties.csv");
const CALIBRATION = pack("calibrated_constrained_parameters.csv");
const MEMBERS = JSON.parse(pack("manifest.json")).model.members;
const scenarioInput = (name) => ({
  emissions: [pack("emissions_historical.csv"), pack(`emissions_${name}.csv`)],
  forcing: pack("forcing_solar_volcanic.csv"),
});

/** Whether two arrays are equal. assert.deepEqual would print a difference of megabytes. */
const same = (a, b) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

/** A fresh instance: memory never shrinks, so tests must not share one. */
async function load(calibration = CALIBRATION) {
  const fair = await instantiate(wasm);
  const ensemble = fair.createEnsemble(SPECIES, calibration);
  return { fair, ensemble, scenario: ensemble.createScenario(scenarioInput("ssp245")) };
}

/** Use up the module's memory: blocks of 1 MiB, then smaller ones. */
function exhaust(fair) {
  for (let size = 1 << 20; size >= 1 << 10; size >>= 1) while (fair.exports.wdm_fair_alloc(size)) {}
}

test("freeing a result twice leaves later results alone", async () => {
  const { ensemble, scenario } = await load();
  const other = ensemble.createScenario(scenarioInput("ssp585"));
  const old = ensemble.run(scenario, { copy: false });
  old.free();
  const live = ensemble.run(scenario, { copy: false });
  const before = live.temperature.slice();
  old.free();
  const next = ensemble.run(other, { copy: false });
  assert.ok(same(live.temperature, before));
  live.free();
  live.free();
  next.free();
  // copies: free() is a no-op and the arrays stay
  const copied = ensemble.run(scenario, { members: [0, 1] });
  copied.free();
  copied.free();
  assert.equal(copied.temperature.length, scenario.timebounds * copied.layers);
});

test("freed objects throw instead of reading released memory", async () => {
  const { ensemble, scenario } = await load();
  const out = ensemble.run(scenario, { copy: false, members: [0, 1] });
  out.free();
  assert.throws(() => out.temperature, /after free/);
  const copy = scenario.clone();
  copy.free();
  copy.free();
  for (const use of [
    () => copy.emissions(),
    () => copy.refresh(),
    () => copy.clone(),
    () => copy.setForcingSeries("solar_erf", []),
    () => ensemble.run(copy),
  ]) {
    assert.throws(use, /scenario was freed/);
  }
  ensemble.free();
  ensemble.free();
  assert.throws(() => ensemble.run(scenario), /ensemble was freed/);
  assert.throws(() => ensemble.createScenario(scenarioInput("ssp245")), /ensemble was freed/);
});

test("the arrays of a result survive growth of the module's memory", async () => {
  const { fair, ensemble, scenario } = await load();
  const options = { members: [420, 1], copy: false };
  const out = ensemble.run(scenario, options);
  const want = ensemble.run(scenario, { ...options, copy: true });
  const bytes = fair.memoryBytes;
  const big = ensemble.run(scenario, { copy: false, concentration: true, species: ["CO2", "CH4", "N2O"] });
  assert.ok(fair.memoryBytes > bytes, "the memory did not grow, so this test shows nothing");
  for (const name of Object.keys(Output)) {
    assert.equal(name in out, name in want, name);
    if (name in want) assert.ok(same(out[name], want[name]), name);
  }
  big.free();
  out.free();
});

test("results above 2 GiB can be read", async () => {
  const { fair, ensemble, scenario } = await load();
  const want = ensemble.run(scenario, { members: [420, 1] });
  // Reserve 2.1 GiB without touching it.
  for (let i = 0; i < 21; i++) assert.notEqual(fair.exports.wdm_fair_alloc(100 << 20), 0);
  // larger than any hole left below, so that it has to lie above
  const out = ensemble.run(scenario, { copy: false });
  assert.ok(out.temperature.byteOffset > 2 ** 31, `at ${out.temperature.byteOffset}`);
  const per = scenario.timebounds * out.layers;
  assert.ok(same(out.temperature.subarray(420 * per, 421 * per), want.temperature));
  out.free();
  // inputs and scenarios up there work too
  const copy = scenario.clone();
  copy.setForcingSeries("solar_erf", new Float64Array(copy.timebounds));
  assert.equal(copy.emissions().length, (copy.timebounds - 1) * ensemble.species.length);
  assert.throws(() => copy.setForcingSeries("solar_erf", [1]), /one value per timebound/);
});

test("bad arguments throw and leak nothing", async () => {
  const { fair, ensemble, scenario } = await load();
  assert.equal(ensemble.size, MEMBERS);
  const species = new Array(200000).fill(2);
  const repeat = (call, error) => {
    for (let i = 0; i < 3; i++) assert.throws(call, error);
    const bytes = fair.memoryBytes;
    for (let i = 0; i < 100; i++) assert.throws(call, error);
    assert.equal(fair.memoryBytes, bytes, String(error));
  };
  repeat(() => ensemble.run(scenario, { reference: "2.1", species }), /reference must be/);
  repeat(() => ensemble.run(scenario, { members: [MEMBERS, 1], species }), /out of bounds/);
  repeat(() => ensemble.run(scenario, { species: [...species, "XYZ"] }), /unknown species/);
  repeat(() => scenario.setForcingSeries("solar_erf", new Float64Array(100000)), /one value per timebound/);
  repeat(() => scenario.setForcingSeries("solar_erf", new Float64Array(551).fill(NaN)), /no finite value/);
  repeat(() => ensemble.createScenario({ emissions: ["x\n"], forcing: "y\n" }), /no year column/);
});

test("per-species outputs without a species list are refused", async () => {
  const { ensemble, scenario } = await load();
  const members = [0, 1];
  // the call that the header of wdm-fair.mjs used to show
  assert.throws(() => ensemble.run(scenario, { members, concentration: ["CO2"] }), /concentration needs `species`/);
  const out = ensemble.run(scenario, { members, concentration: true, species: ["CO2"] });
  assert.equal(out.concentration.length, scenario.timebounds);
});

test("scenarios of another instance or species order are refused", async () => {
  const [a, b] = [await load(), await load()];
  assert.throws(() => a.ensemble.run(b.scenario), /another instance/);
  const lines = SPECIES.split("\n");
  [lines[6], lines[7]] = [lines[7], lines[6]];
  const swapped = a.fair.createEnsemble(lines.join("\n"), CALIBRATION);
  assert.throws(() => swapped.run(a.scenario), /different species table/);
});

test("running out of memory is an error that says so", async () => {
  const { fair, ensemble, scenario } = await load();
  // more bytes than 32 bits can count
  const species = new Array(200000).fill(2);
  assert.throws(() => ensemble.run(scenario, { concentration: true, species }), /wdm-fair: the requested outputs are too large/);
  exhaust(fair);
  assert.throws(() => ensemble.run(scenario, { concentration: true, species: ["CO2"] }), /wdm-fair: out of memory/);
  assert.throws(() => scenario.clone(), /wdm-fair: out of memory/);
  assert.throws(() => scenario.setForcingSeries("solar_erf", new Float64Array(551)), /wdm-fair: out of memory/);
});

test("a calibration header cannot demand memory", async () => {
  const fair = await instantiate(wasm);
  assert.throws(() => fair.createEnsemble(SPECIES, "clim_c400000000\n1\n"), /wdm-fair: calibration needs columns/);
});

test("edited emissions that use up a gas are flagged", async () => {
  const { ensemble, scenario } = await load();
  const members = [420, 1];
  assert.deepEqual([...ensemble.run(scenario, { members }).nonphysicalFrom], [Infinity]);
  const edited = scenario.clone();
  const table = edited.emissions();
  const ffi = ensemble.speciesIndex("CO2 FFI");
  for (let t = 2030 - 1750; t < edited.timebounds - 1; t++) table[t * ensemble.species.length + ffi] = -100;
  edited.refresh();
  const out = ensemble.run(edited, { members, concentration: true, species: ["CO2"] });
  const first = out.startYear + out.concentration.findIndex((c) => c < 0);
  assert.ok(first > 2030);
  assert.deepEqual([...out.nonphysicalFrom], [first]);
  // a halogenated gas, whose forcing stays defined
  const noHfc = scenario.clone();
  const hfc = ensemble.speciesIndex("HFC-134a");
  noHfc.editEmissions((e) => {
    for (let t = 2030 - 1750; t < noHfc.timebounds - 1; t++) e[t * ensemble.species.length + hfc] = -1000;
  });
  const gas = ensemble.run(noHfc, { members, concentration: true, species: ["HFC-134a"] });
  assert.deepEqual([...gas.nonphysicalFrom], [gas.startYear + gas.concentration.findIndex((c) => c < 0)]);
});

test("editEmissions works after the memory has grown, and refuses growth inside it", async () => {
  const { fair, ensemble, scenario } = await load();
  const members = [420, 1];
  const want = scenario.clone();
  want.emissions().fill(0);
  want.refresh();
  const kept = scenario.emissions();
  const grow = () => {
    const bytes = fair.memoryBytes;
    const made = [];
    while (fair.memoryBytes === bytes) made.push(ensemble.run(scenario, { copy: false }));
    made.forEach((out) => out.free());
  };
  grow();
  assert.equal(kept.length, 0, "a kept view is documented to be emptied by growth");
  scenario.editEmissions((table) => table.fill(0));
  assert.ok(same(ensemble.run(scenario, { members }).temperature, ensemble.run(want, { members }).temperature));
  assert.throws(() => scenario.editEmissions(grow), /memory grew during editEmissions/);
  // refreshed even if the edit throws halfway: total CO2 is the sum of its parts
  const [co2, ffi] = ["CO2", "CO2 FFI"].map((name) => ensemble.speciesIndex(name));
  assert.throws(
    () =>
      scenario.editEmissions((table) => {
        table[ffi] = 5;
        throw new Error("halfway");
      }),
    /halfway/,
  );
  assert.equal(scenario.emissions()[co2], 5);
});
