// JavaScript wrapper around the C interface of the wdm-fair WebAssembly
// module (see src/ffi.rs). Works in browsers, web workers and Node 22+.
// No build step and no dependencies.
//
//   import { instantiate } from "./wdm-fair.mjs";
//   const fair = await instantiate(fetch("wdm_fair.wasm"));
//   const ensemble = fair.createEnsemble(speciesCsv, calibrationCsv);
//   const scenario = ensemble.createScenario({ emissions: [historyCsv, futureCsv], forcing: forcingCsv });
//   const out = ensemble.run(scenario, { concentration: true, species: ["CO2"] });
//   out.temperature;   // Float64Array, [member][timebound][layer]
//
// Objects hold memory inside the module: call free() when done with them.
// free() may be called more than once; anything else on a freed object throws.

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
  nonphysicalFrom: 11,
});

/** Outputs kept for the species listed in `species`. */
const PER_SPECIES = ["speciesForcing", "concentration", "airborneEmissions", "airborneFraction"];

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

  /**
   * Call `body(put)`, where `put(typedArray)` copies an array into the module
   * and returns its pointer. Everything put there is released afterwards,
   * whether `body` returns or throws.
   */
  _withInputs(body) {
    const x = this.exports;
    const held = [];
    const put = (array) => {
      const size = array.byteLength;
      // Addresses above 2 GiB arrive as negative numbers, hence `>>> 0`.
      const pointer = x.wdm_fair_alloc(size) >>> 0;
      if (size === 0) return 0;
      if (!pointer) throw new Error("wdm-fair: out of memory");
      held.push([pointer, size]);
      new Uint8Array(x.memory.buffer, pointer, size).set(new Uint8Array(array.buffer, array.byteOffset, size));
      return pointer;
    };
    try {
      return body(put);
    } finally {
      for (const [pointer, size] of held) x.wdm_fair_free(pointer, size);
    }
  }

  /** A handle returned by the module, or the error behind a null one. */
  _checked(handle) {
    if (!handle) throw this._lastError();
    return handle >>> 0;
  }

  _lastError() {
    const x = this.exports;
    const pointer = x.wdm_fair_last_error_ptr() >>> 0;
    const bytes = new Uint8Array(x.memory.buffer, pointer, x.wdm_fair_last_error_len() >>> 0);
    return new Error(`wdm-fair: ${decoder.decode(bytes)}`);
  }

  /**
   * Build an ensemble from the species table and a fair-calibrate posterior.
   * @param {string} speciesCsv species_configs_properties.csv
   * @param {string} calibrationCsv calibrated_constrained_parameters.csv
   */
  createEnsemble(speciesCsv, calibrationCsv) {
    const species = encoder.encode(speciesCsv);
    const calibration = encoder.encode(calibrationCsv);
    const handle = this._withInputs((put) =>
      this.exports.wdm_fair_ensemble_new(put(species), species.length, put(calibration), calibration.length),
    );
    return new Ensemble(this, this._checked(handle));
  }
}

class Ensemble {
  constructor(fair, handle) {
    this.fair = fair;
    this.handle = handle;
    const x = fair.exports;
    /** Number of members. */
    this.size = x.wdm_fair_ensemble_len(handle);
    const pointer = x.wdm_fair_species_names_ptr(handle) >>> 0;
    const names = new Uint8Array(x.memory.buffer, pointer, x.wdm_fair_species_names_len(handle));
    /** Species names; per-species arrays use this order. */
    this.species = Object.freeze(decoder.decode(names).split("\n"));
    this._index = new Map(this.species.map((name, i) => [name, i]));
  }

  _live() {
    if (!this.handle) throw new Error("wdm-fair: the ensemble was freed");
    return this.handle;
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
    const ensemble = this._live();
    const [first, second, forced] = [emissions[0], emissions[1] ?? "", forcing].map((text) => encoder.encode(text));
    const handle = this.fair._withInputs((put) =>
      this.fair.exports.wdm_fair_scenario_new(
        ensemble,
        put(first),
        first.length,
        put(second),
        second.length,
        put(forced),
        forced.length,
      ),
    );
    return new Scenario(this, this.fair._checked(handle));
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
   *   species            names or indices of the species for per-species outputs;
   *                      needed if one of those is asked for
   *   copy               false to return views into module memory instead of
   *                      copies. Each access to such an array (`out.temperature`)
   *                      makes a view that is valid at that moment; one kept in a
   *                      variable is emptied by any later call that grows the
   *                      module's memory. After free() the arrays throw.
   *
   * Returns { members, timebounds, layers, startYear, species, ecs, tcr, nonphysicalFrom, ...arrays, free() }.
   * nonphysicalFrom holds, for each member, the year from which its results
   * mean nothing, or Infinity. Check it after editing emissions.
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
    const unlisted = PER_SPECIES.find((name) => wanted[name] && species.length === 0);
    if (unlisted) throw new Error(`wdm-fair: ${unlisted} needs \`species\`, e.g. { ${unlisted}: true, species: ["CO2"] }`);
    const reference = { "2.2": 22, "2.3": 23 }[options.reference ?? "2.3"];
    if (reference === undefined) throw new Error('wdm-fair: reference must be "2.2" or "2.3"');
    if (scenario.ensemble.fair !== fair) throw new Error("wdm-fair: the scenario belongs to another instance of the module");
    const ensemble = this._live();
    const input = scenario._live();
    let handle = fair._withInputs((put) =>
      x.wdm_fair_run(
        ensemble,
        input,
        start,
        count,
        reference,
        options.stochastic ? 1 : 0,
        flags,
        put(Uint32Array.from(species)),
        species.length,
      ),
    );
    handle = fair._checked(handle);

    const free = () => {
      if (handle) x.wdm_fair_output_free(handle);
      handle = 0;
    };
    const copy = options.copy ?? true;
    try {
      const result = {
        members: count,
        timebounds: scenario.timebounds,
        layers: x.wdm_fair_output_layers(handle),
        startYear: scenario.startYear,
        species: species.map((i) => this.species[i]),
      };
      for (const [name, which] of Object.entries(Output)) {
        const length = x.wdm_fair_output_len(handle, which) >>> 0;
        if (!length) continue;
        const pointer = x.wdm_fair_output_ptr(handle, which) >>> 0;
        const view = () => new Float64Array(x.memory.buffer, pointer, length);
        if (copy) {
          result[name] = view().slice();
          continue;
        }
        // The module's arrays stay where they are until freed, but growing its
        // memory replaces the buffer: make the view when it is asked for.
        let latest = view();
        Object.defineProperty(result, name, {
          enumerable: true,
          get() {
            if (!handle) throw new Error(`wdm-fair: ${name} was read after free()`);
            if (latest.buffer !== x.memory.buffer) latest = view();
            return latest;
          },
        });
      }
      if (copy) free();
      result.free = free;
      return result;
    } catch (error) {
      free();
      throw error;
    }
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

  _live() {
    if (!this.handle) throw new Error("wdm-fair: the scenario was freed");
    return this.handle;
  }

  /**
   * A view of the emissions inside the module, [timepoint * nSpecies + species].
   * Edit it at once, then call refresh(). Any call that grows the module's
   * memory (creating objects, running) cuts the view off: its length becomes 0
   * and JavaScript ignores writes to it without an error. editEmissions() does
   * not have that problem.
   *
   * Emissions far below zero can use up a gas. The run then still returns
   * numbers, as Python FaIR does; its `nonphysicalFrom` tells from which year
   * they mean nothing.
   */
  emissions() {
    const x = this.ensemble.fair.exports;
    const pointer = x.wdm_fair_scenario_emissions_ptr(this._live()) >>> 0;
    return new Float64Array(x.memory.buffer, pointer, (this.timebounds - 1) * this.ensemble.species.length);
  }

  /**
   * Change emissions: edit(table) gets the array described at emissions(), and
   * refresh() follows. Use `table` only inside `edit`. Throws if the module's
   * memory grew meanwhile, because writes after that would have been lost.
   */
  editEmissions(edit) {
    const table = this.emissions();
    try {
      edit(table);
    } finally {
      this.refresh();
    }
    if (table.buffer !== this.ensemble.fair.exports.memory.buffer) {
      throw new Error("wdm-fair: the module's memory grew during editEmissions, so edits may be lost; do not run or create objects in it");
    }
  }

  /** Recompute total CO2 and cumulative emissions after editing emissions. */
  refresh() {
    this.ensemble.fair.exports.wdm_fair_scenario_refresh(this._live());
  }

  /** Replace a prescribed forcing series (one finite value per timebound), e.g. "solar_erf". */
  setForcingSeries(name, values) {
    const fair = this.ensemble.fair;
    const scenario = this._live();
    const text = encoder.encode(name);
    const numbers = Float64Array.from(values);
    const status = fair._withInputs((put) =>
      fair.exports.wdm_fair_scenario_set_forcing_series(scenario, put(text), text.length, put(numbers), numbers.length),
    );
    if (status !== 0) throw fair._lastError();
  }

  /** An independent copy, for trying changes. */
  clone() {
    const fair = this.ensemble.fair;
    return new Scenario(this.ensemble, fair._checked(fair.exports.wdm_fair_scenario_clone(this._live())));
  }

  /** Release the scenario. */
  free() {
    if (this.handle) this.ensemble.fair.exports.wdm_fair_scenario_free(this.handle);
    this.handle = 0;
  }
}
