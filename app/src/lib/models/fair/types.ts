// The vocabulary of the FaIR service: what a page asks for and what it gets.

import type { PackIdentity } from '../../packs/verified';

/** One of the scenarios in packs/scenarios, by the key shared with the graph stores (`ssp245`). */
export interface ScenarioInfo {
	id: string;
	/** For people: `SSP2-4.5`. */
	label: string;
}

/**
 * A change to one species' emissions over the calendar years `from`..`to`
 * inclusive. Edits are applied in order to a copy of the base scenario.
 */
export type EmissionsEdit =
	| { kind: 'scale'; species: string; from: number; to: number; factor: number }
	/** One value per year from `from`, in the species' own unit. */
	| { kind: 'replace'; species: string; from: number; values: number[] };

export interface EmissionsPath {
	/** Id of the base scenario. */
	scenario: string;
	edits?: EmissionsEdit[];
}

/**
 * A quantity to return. Per-species quantities name the species after a colon:
 * `concentration:CO2`. `speciesForcing` also takes a sum, added up member by
 * member before the percentiles are taken: `speciesForcing:CH4+N2O`.
 */
export type SeriesId =
	| 'warming'
	| 'forcing'
	| 'toaImbalance'
	| 'oceanHeatContentChange'
	| `speciesForcing:${string}`
	| `concentration:${string}`
	| `airborneEmissions:${string}`
	| `airborneFraction:${string}`;

/** Calendar years, both inclusive. */
export interface Period {
	from: number;
	to: number;
}

export interface FairRequest extends EmissionsPath {
	/** Default `['warming']`. */
	outputs?: SeriesId[];
	/** Default 5, 17, 50, 83, 95. */
	percentiles?: number[];
	/** Warming is relative to each member's own mean over these years. Default 1850–1900; null keeps the model's 1750 start as zero. */
	baseline?: Period | null;
	/** Periods to summarise each output over, member by member. Default 2081–2100. */
	periods?: Period[];
	/** A contiguous part of the ensemble. Default all members. */
	members?: { start: number; count: number };
	/** Add internal variability from the crate's seeded generator. Default false. */
	internalVariability?: boolean;
	/** Outputs to return for every member as well: 8 bytes × members × 551 each. */
	memberSeries?: SeriesId[];
}

export interface PeriodSummary extends Period {
	/** One value per requested percentile, taken over the members' period means. */
	values: number[];
}

export interface EnsembleSeries {
	id: SeriesId;
	unit: string;
	percentiles: number[];
	/** One array per percentile, aligned with `FairRun.years`. */
	bands: Float64Array<ArrayBuffer>[];
	periods: PeriodSummary[];
	/** `[member * years.length + year]`, if asked for in `memberSeries`. */
	members?: Float64Array<ArrayBuffer>;
}

/** Everything that decides the numbers, with defaults filled in. The run registry hashes this. */
export interface FairInputs {
	scenario: string;
	edits: EmissionsEdit[];
	baseline: Period | null;
	members: { start: number; count: number };
	internalVariability: boolean;
}

export interface ModelIdentity {
	/** `wdm-fair` */
	crate: string;
	version: string;
	/** SHA-256 of the WebAssembly module. */
	sha256: string;
	/** What the crate reproduces, for people. */
	description: string;
}

/** The module flags the first year each member leaves the model's physical range. */
export interface FairDomain {
	count: number;
	firstYear: number | null;
	/** Cumulative counts in ascending year order, only when the count changes. */
	changes: { year: number; count: number }[];
	/** In the order of the requested members. Null means in range throughout. */
	memberYears?: (number | null)[];
}

export interface FairRun {
	/** Check this before interpreting results, including percentile bands. */
	domain: FairDomain;
	scenario: ScenarioInfo;
	inputs: FairInputs;
	model: ModelIdentity;
	packs: PackIdentity[];
	/** Values are at the start of these years: 1750, 1751, …, 2300. */
	years: Float64Array<ArrayBuffer>;
	series: Partial<Record<SeriesId, EnsembleSeries>>;
	/** Equilibrium climate sensitivity of each member, °C per doubling of CO2. */
	ecs: Float64Array<ArrayBuffer>;
	/** Transient climate response of each member, °C. */
	tcr: Float64Array<ArrayBuffer>;
	/** Milliseconds in the worker: the whole run, the model, the percentiles. */
	timing: { totalMs: number; modelMs: number; statisticsMs: number };
}

export interface FairInfo {
	scenarios: ScenarioInfo[];
	/** Ensemble size. */
	members: number;
	/** First and last calendar year with emissions. */
	emissionYears: Period;
	/** Species whose emissions can be edited, with their units. */
	emittedSpecies: { name: string; unit: string }[];
	/** Every species, including derived ones such as `Ozone`; names for per-species outputs. */
	species: string[];
	model: ModelIdentity;
	packs: PackIdentity[];
}

export interface EmissionsTable {
	/** Calendar years. */
	years: Float64Array<ArrayBuffer>;
	/** One series per species asked for. */
	series: Record<string, Float64Array<ArrayBuffer>>;
}
