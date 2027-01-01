// Type declarations for wdm-fair.mjs.

/** Interface version this wrapper was written for. */
export const ABI_VERSION: number;

/** Output selectors of the C interface. */
export const Output: Readonly<{
  temperature: 0;
  forcingSum: 1;
  toaImbalance: 2;
  oceanHeatContentChange: 3;
  stochasticForcing: 4;
  speciesForcing: 5;
  concentration: 6;
  airborneEmissions: 7;
  airborneFraction: 8;
  ecs: 9;
  tcr: 10;
  nonphysicalFrom: 11;
}>;

/** Compile and instantiate the WebAssembly module. */
export function instantiate(
  source: BufferSource | WebAssembly.Module | Response | Promise<BufferSource | WebAssembly.Module | Response>,
): Promise<Fair>;

export interface Fair {
  /** Bytes of linear memory currently reserved by the module. */
  readonly memoryBytes: number;
  /**
   * Build an ensemble from the species table and a fair-calibrate posterior,
   * both as CSV text.
   */
  createEnsemble(speciesCsv: string, calibrationCsv: string): Ensemble;
}

export interface ScenarioInput {
  /** One or two emissions tables (history, then future), as CSV text. */
  emissions: string[];
  /** The table of prescribed forcing series, as CSV text. */
  forcing: string;
}

export interface RunOptions {
  /** `[start, count]`; default all members. */
  members?: [number, number];
  /** Which FaIR release to follow where they differ. Default `"2.3"`. */
  reference?: "2.2" | "2.3";
  /** Add internal variability from the seeded generator. Default false. */
  stochastic?: boolean;
  /** Keep layer temperatures. Default true. */
  temperature?: boolean;
  /** Keep total forcing. Default true. */
  forcingSum?: boolean;
  /** Keep the top-of-atmosphere imbalance. Default true. */
  toaImbalance?: boolean;
  /** Keep the ocean heat content change. Default true. */
  oceanHeatContentChange?: boolean;
  /** Keep the stochastic forcing. Default false. */
  stochasticForcing?: boolean;
  /** Keep forcing for each species in `species`. Default false. */
  speciesForcing?: boolean;
  /** Keep concentrations for each species in `species`. Default false. */
  concentration?: boolean;
  /** Keep airborne emissions for each species in `species`. Default false. */
  airborneEmissions?: boolean;
  /** Keep airborne fractions for each species in `species`. Default false. */
  airborneFraction?: boolean;
  /** Names or indices of the species for per-species outputs; needed if one of those is asked for. */
  species?: (string | number)[];
  /**
   * Return copies (default) or, if false, views into module memory. Each
   * access to an array of the result makes a view that is valid at that
   * moment. One kept in a variable is emptied by any later call that grows
   * the module's memory. After `free()` the arrays throw.
   */
  copy?: boolean;
}

/**
 * Results of a run. Series are on timebounds (index 0 is the initial state)
 * and are laid out member by member: `[member * timebounds + t]`, with an
 * innermost layer or species index where there is one.
 */
export interface RunResult {
  members: number;
  timebounds: number;
  layers: number;
  /** Year of timebound 0. */
  startYear: number;
  /** Names of the species of the per-species arrays, in order. */
  species: string[];
  /** Layer temperature anomalies, K: `[member][timebound][layer]`; layer 0 is the surface. */
  temperature?: Float64Array;
  /** Total effective radiative forcing, W m⁻²: `[member][timebound]`. */
  forcingSum?: Float64Array;
  /** Top-of-atmosphere energy imbalance, W m⁻². */
  toaImbalance?: Float64Array;
  /** Ocean heat content change, J. */
  oceanHeatContentChange?: Float64Array;
  /** Stochastic forcing of the energy balance model, W m⁻². */
  stochasticForcing?: Float64Array;
  /** Forcing by species, W m⁻²: `[member][timebound][species]`. */
  speciesForcing?: Float64Array;
  /** Concentration: ppm (CO2), ppb (CH4, N2O) or ppt. */
  concentration?: Float64Array;
  /** Emissions still airborne, in emission units. */
  airborneEmissions?: Float64Array;
  /** Airborne emissions over cumulative emissions. */
  airborneFraction?: Float64Array;
  /** Equilibrium climate sensitivity of each member, K. */
  ecs: Float64Array;
  /** Transient climate response of each member, K. */
  tcr: Float64Array;
  /**
   * The year from which each member's results mean nothing, or Infinity.
   * Finite where edited emissions drove CO2, CH4 or N2O below zero, a
   * halogenated gas below -0.001 ppt, or made another forcing undefined; the series still hold the numbers Python FaIR
   * gives, which can look plausible.
   */
  nonphysicalFrom: Float64Array;
  /** Release the results (a no-op unless `copy: false` was given). May be called again. */
  free(): void;
}

export interface Ensemble {
  /** Number of members. */
  readonly size: number;
  /** Species names; per-species arrays use this order. */
  readonly species: readonly string[];
  /** Index of a species by name; throws if unknown. */
  speciesIndex(name: string): number;
  /** Read a scenario from CSV text. */
  createScenario(input: ScenarioInput): Scenario;
  /** Run members through a scenario. */
  run(scenario: Scenario, options?: RunOptions): RunResult;
  /** Release the ensemble. */
  free(): void;
}

export interface Scenario {
  /** Number of timebounds: years of emissions plus one. */
  readonly timebounds: number;
  /** Year of the first timebound. */
  readonly startYear: number;
  /**
   * A view of the emissions inside the module,
   * `[timepoint * nSpecies + species]`. Edit, then call `refresh()`.
   * After running edited emissions, check `RunResult.nonphysicalFrom`.
   *
   * Do not keep the view: any call that grows the module's memory (creating
   * objects, running) empties it, and JavaScript then ignores writes to it
   * without an error. Prefer `editEmissions`.
   */
  emissions(): Float64Array;
  /**
   * Change emissions: `edit` gets the array described at `emissions()`, and
   * `refresh()` follows. Use the array only inside `edit`, synchronously.
   * Throws if the module's memory grew meanwhile, because later writes would
   * have been lost.
   */
  editEmissions(edit: (table: Float64Array) => void): void;
  /** Recompute total CO2 and cumulative emissions after editing emissions. */
  refresh(): void;
  /** Replace a prescribed forcing series; one finite value per timebound. */
  setForcingSeries(name: string, values: ArrayLike<number>): void;
  /** An independent copy. */
  clone(): Scenario;
  /** Release the scenario. */
  free(): void;
}
