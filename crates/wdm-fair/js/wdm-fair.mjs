// JavaScript wrapper around the C interface of the wdm-fair WebAssembly
// module (see src/ffi.rs). Works in browsers, web workers and Node 22+.
// No build step and no dependencies.
//
//   import { instantiate } from "./wdm-fair.mjs";
//   const fair = await instantiate(fetch("wdm_fair.wasm"));
//   const ensemble = fair.createEnsemble(speciesCsv, calibrationCsv);
//   const scenario = ensemble.createScenario({ emissions: [historyCsv, futureCsv], forcing: forcingCsv });
//   const out = ensemble.run(scenario, { concentration: ["CO2"] });
//   out.temperature;   // Float64Array, [member][timebound][layer]
//
// Objects hold memory inside the module: call free() when done with them.

/** Interface version this wrapper was written for. */
export const ABI_VERSION = 1;

/** Output selectors, as in src/ffi.rs. */
export const Output = Object.freeze({
  temperature: 0,
  forcingSum: 1,
  toaImbalance: 2,
  oceanHeatContentChange: 3,
  stochasticForcing: 4,
  speciesForcing: 5,
  concentration: 6,
  airborneEmissions: 7,
  airborneFraction: 8,
  ecs: 9,
  tcr: 10,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Compile and instantiate the module.
 * @param source bytes, a compiled module, a Response, or a promise of one
 */
export async function instantiate(source) {
  source = await source;
  let instance;
  if (source instanceof WebAssembly.Module) {
    instance = await WebAssembly.instantiate(source, {});
  } else if (typeof Response !== "undefined" && source instanceof Response) {
    ({ instance } = await WebAssembly.instantiate(await source.arrayBuffer(), {}));
  } else {
    ({ instance } = await WebAssembly.instantiate(source, {}));
  }
  return new Fair(instance.exports);
}

class Fair {
  constructor(exports) {
    this.exports = exports;
    const version = exports.wdm_fair_abi_version();
    if (version !== ABI_VERSION) {
      throw new Error(`wdm-fair: module has interface version ${version}, wrapper expects ${ABI_VERSION}`);
    }
  }

  /** Bytes of linear memory currently reserved by the module. */
  get memoryBytes() {
    return this.exports.memory.buffer.byteLength;
  }

  /** Copy text into the module; returns [pointer, length]. */
  _text(string) {
    const bytes = encoder.encode(string);
    const pointer = this.exports.wdm_fair_alloc(bytes.length);
    if (bytes.length && !pointer) throw new Error("wdm-fair: out of memory");
    new Uint8Array(this.exports.memory.buffer, pointer, bytes.length).set(bytes);
    return [pointer, bytes.length];
  }

  _lastError() {
    const x = this.exports;
    const bytes = new Uint8Array(x.memory.buffer, x.wdm_fair_last_error_ptr(), x.wdm_fair_last_error_len());
    return new Error(`wdm-fair: ${decoder.decode(bytes)}`);
  }

  /**
   * Build an ensemble from the species table and a fair-calibrate posterior.
   * @param {string} speciesCsv species_configs_properties.csv
   * @param {string} calibrationCsv calibrated_constrained_parameters.csv
   */
  createEnsemble(speciesCsv, calibrationCsv) {
    const x = this.exports;
    const [sp, sl] = this._text(speciesCsv);
    const [cp, cl] = this._text(calibrationCsv);
    const handle = x.wdm_fair_ensemble_new(sp, sl, cp, cl);
    x.wdm_fair_free(sp, sl);
    x.wdm_fair_free(cp, cl);
    if (!handle) throw this._lastError();
    return new Ensemble(this, handle);
  }
}

class Ensemble {
  constructor(fair, handle) {
    this.fair = fair;
    this.handle = handle;
    const x = fair.exports;
    /** Number of members. */
    this.size = x.wdm_fair_ensemble_len(handle);
    const names = new Uint8Array(x.memory.buffer, x.wdm_fair_species_names_ptr(handle), x.wdm_fair_species_names_len(handle));
    /** Species names; per-species arrays use this order. */
    this.species = Object.freeze(decoder.decode(names).split("\n"));
    this._index = new Map(this.species.map((name, i) => [name, i]));
  }

  /** Index of a species by name; throws if unknown. */
  speciesIndex(name) {
    const index = this._index.get(name);
    if (index === undefined) throw new Error(`wdm-fair: unknown species ${JSON.stringify(name)}`);
    return index;
  }

  /**
   * Read a scenario from CSV text.
   * @param {{emissions: string[], forcing: string}} input one or two emissions tables (history, future) and the forcing table
   */
  createScenario({ emissions, forcing }) {
    if (emissions.length < 1 || emissions.length > 2) throw new Error("wdm-fair: give one or two emissions tables");
    const fair = this.fair;
    const x = fair.exports;
    const [ap, al] = fair._text(emissions[0]);
    const [bp, bl] = fair._text(emissions[1] ?? "");
    const [fp, fl] = fair._text(forcing);
    const handle = x.wdm_fair_scenario_new(this.handle, ap, al, bp, bl, fp, fl);
    x.wdm_fair_free(ap, al);
    x.wdm_fair_free(bp, bl);
    x.wdm_fair_free(fp, fl);
    if (!handle) throw fair._lastError();
    return new Scenario(this, handle);
  }

  /**
   * Run members through a scenario.
   *
   * options:
   *   members            [start, count]; default all members
   *   reference          "2.3" (default) or "2.2": which FaIR release to follow
   *   stochastic         true to add internal variability from the seeded generator
   *   temperature, forcingSum, toaImbalance, oceanHeatContentChange
   *                      keep these series (default true)
   *   stochasticForcing  keep this series (default false)
   *   speciesForcing, concentration, airborneEmissions, airborneFraction
   *                      true to keep these for the species listed in `species`
   *   species            names or indices of the species for per-species outputs
   *   copy               false to return views into module memory instead of
   *                      copies; views are invalidated by free() and by any later
   *                      call that grows the module's memory
   *
   * Returns { members, timebounds, layers, startYear, species, ecs, tcr, ...arrays, free() }.
   */
  run(scenario, options = {}) {
    const fair = this.fair;
    const x = fair.exports;
    const [start, count] = options.members ?? [0, this.size];
    const wanted = {
      temperature: options.temperature ?? true,
      forcingSum: options.forcingSum ?? true,
      toaImbalance: options.toaImbalance ?? true,
      oceanHeatContentChange: options.oceanHeatContentChange ?? true,
      stochasticForcing: options.stochasticForcing ?? false,
      speciesForcing: options.speciesForcing ?? false,
      concentration: options.concentration ?? false,
      airborneEmissions: options.airborneEmissions ?? false,
      airborneFraction: options.airborneFraction ?? false,
    };
    let flags = 0;
    for (const [name, on] of Object.entries(wanted)) if (on) flags |= 1 << Output[name];
    const species = (options.species ?? []).map((s) => (typeof s === "number" ? s : this.speciesIndex(s)));
    const pointer = x.wdm_fair_alloc(species.length * 4);
    new Uint32Array(x.memory.buffer, pointer, species.length).set(species);
    const reference = { "2.2": 22, "2.3": 23 }[options.reference ?? "2.3"];
    if (reference === undefined) throw new Error('wdm-fair: reference must be "2.2" or "2.3"');
    const handle = x.wdm_fair_run(this.handle, scenario.handle, start, count, reference, options.stochastic ? 1 : 0, flags, pointer, species.length);
    x.wdm_fair_free(pointer, species.length * 4);
    if (!handle) throw fair._lastError();

    const copy = options.copy ?? true;
    const result = {
      members: count,
      timebounds: scenario.timebounds,
      layers: x.wdm_fair_output_layers(handle),
      startYear: scenario.startYear,
      species: species.map((i) => this.species[i]),
    };
    for (const [name, which] of Object.entries(Output)) {
      const length = x.wdm_fair_output_len(handle, which);
      if (!length) continue;
      const view = new Float64Array(x.memory.buffer, x.wdm_fair_output_ptr(handle, which), length);
      result[name] = copy ? view.slice() : view;
    }
    if (copy) {
      x.wdm_fair_output_free(handle);
      result.free = () => {};
    } else {
      result.free = () => x.wdm_fair_output_free(handle);
    }
    return result;
  }

  /** Release the ensemble. Scenarios made from it must be freed separately. */
  free() {
    if (this.handle) this.fair.exports.wdm_fair_ensemble_free(this.handle);
    this.handle = 0;
  }
}

class Scenario {
  constructor(ensemble, handle) {
    this.ensemble = ensemble;
    this.handle = handle;
    const x = ensemble.fair.exports;
    /** Number of timebounds: years of emissions plus one. */
    this.timebounds = x.wdm_fair_scenario_timebounds(handle);
    /** Year of the first timebound. */
    this.startYear = x.wdm_fair_scenario_start_year(handle);
  }

  /**
   * A view of the emissions inside the module, [timepoint * nSpecies + species].
   * Edit it, then call refresh(). Get a new view after any call that may grow
   * the module's memory (creating objects, running).
   */
  emissions() {
    const x = this.ensemble.fair.exports;
    const length = (this.timebounds - 1) * this.ensemble.species.length;
    return new Float64Array(x.memory.buffer, x.wdm_fair_scenario_emissions_ptr(this.handle), length);
  }

  /** Recompute total CO2 and cumulative emissions after editing emissions. */
  refresh() {
    this.ensemble.fair.exports.wdm_fair_scenario_refresh(this.handle);
  }

  /** Replace a prescribed forcing series (one value per timebound), e.g. "solar_erf". */
  setForcingSeries(name, values) {
    const fair = this.ensemble.fair;
    const x = fair.exports;
    const [np, nl] = fair._text(name);
    const pointer = x.wdm_fair_alloc(values.length * 8);
    new Float64Array(x.memory.buffer, pointer, values.length).set(values);
    const status = x.wdm_fair_scenario_set_forcing_series(this.handle, np, nl, pointer, values.length);
    x.wdm_fair_free(np, nl);
    x.wdm_fair_free(pointer, values.length * 8);
    if (status !== 0) throw fair._lastError();
  }

  /** An independent copy, for trying changes. */
  clone() {
    return new Scenario(this.ensemble, this.ensemble.fair.exports.wdm_fair_scenario_clone(this.handle));
  }

  /** Release the scenario. */
  free() {
    if (this.handle) this.ensemble.fair.exports.wdm_fair_scenario_free(this.handle);
    this.handle = 0;
  }
}
