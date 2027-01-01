// Carbon-budget arithmetic. Pure: no fetching, no model, no Svelte.
//
// Units: GtCO2, GtCO2 a year, °C. A budget "from Y" counts emissions from the
// start of year Y. Yearly emissions are totals for the calendar year.

import type { EmissionsEdit } from '../models/fair';
import type { Assessment, GlobalYear, Limit, WarmingYear } from './packs';

export const sum = (values: Iterable<number>): number => {
	let total = 0;
	for (const v of values) total += v;
	return total;
};

/** World CO2 emitted from the start of `from` to the end of `to`. Every year must be in the table. */
export function emittedBetween(history: readonly GlobalYear[], from: number, to: number): number {
	const years = history.filter((h) => h.year >= from && h.year <= to);
	if (years.length !== to - from + 1) throw new Error(`emissions are not known for every year of ${from}–${to}`);
	return sum(years.map((h) => h.total));
}

/** What is left of an assessed budget at the start of `at`. Negative once it is overspent. */
export function remainingBudget(assessment: Assessment, limit: Limit, likelihood: number, history: readonly GlobalYear[], at: number): number {
	const column = assessment.likelihoods.indexOf(likelihood);
	const assessed = assessment.budgets[limit]?.[column];
	if (assessed === undefined) throw new Error(`${assessment.label} has no budget for ${limit} °C at ${likelihood} %`);
	return at === assessment.from ? assessed : assessed - emittedBetween(history, assessment.from, at - 1);
}

/** When a budget counted from the start of `from` is used up at a constant rate, as a decimal year. Null if it already is. */
export function runsOutAt(remaining: number, annual: number, from: number): number | null {
	if (remaining <= 0) return null;
	return annual > 0 ? from + remaining / annual : Infinity;
}

// ---- pathways --------------------------------------------------------------

export type Shape = 'linear' | 'exponential';

export interface PathwayChoice {
	shape: Shape;
	/** The first year of cuts. Emissions stay at the starting level until then. */
	cutsFrom: number;
	/** The first year with no net emissions. */
	netZero: number;
}

/** An exponential decline never reaches zero. It is drawn to this share of the start, and removals are taken to balance the rest from the net-zero year on. */
export const RESIDUAL = 0.05;

/**
 * Yearly emissions from the start of `from` to `to`, falling from `start`, the
 * level of the year before. Zero from the net-zero year; never negative,
 * because the proportionality between CO2 and warming is not established for
 * net removal (AR6 WGI, caption of Figure SPM.10).
 *
 *   linear:       E(y) = E₀ · (N − y) / (N − s)
 *   exponential:  E(y) = E₀ · r^((y − s) / (N − s))      with r = RESIDUAL
 *
 * for s ≤ y < N, where s is the last year at the starting level and N net zero.
 */
export function pathway(start: number, { shape, cutsFrom, netZero }: PathwayChoice, from: number, to: number): { years: number[]; values: number[] } {
	if (!(cutsFrom >= from && netZero > cutsFrom)) throw new Error(`cuts must start in ${from} or later, and before net zero`);
	const last = cutsFrom - 1;
	const years = Array.from({ length: to - from + 1 }, (_, i) => from + i);
	const values = years.map((y) => {
		if (y <= last) return start;
		if (y >= netZero) return 0;
		const done = (y - last) / (netZero - last);
		return shape === 'linear' ? start * (1 - done) : start * RESIDUAL ** done;
	});
	return { years, values };
}

/** Running total: the amount emitted by the end of each year. */
export function cumulative(values: readonly number[]): number[] {
	let total = 0;
	return values.map((v) => (total += v));
}

/** The first year whose end finds more emitted than `budget`; null if that never happens. */
export function exceededIn(years: readonly number[], values: readonly number[], budget: number): number | null {
	if (budget <= 0) return years[0] ?? null;
	const at = cumulative(values).findIndex((total) => total > budget);
	return at < 0 ? null : years[at]!;
}

// ---- warming ---------------------------------------------------------------

export interface Range {
	best: number;
	low: number;
	high: number;
}

/** Warming caused by an amount of CO2: ΔT = TCRE × E, with TCRE in °C per 1000 GtCO2. */
export const warmingFrom = (co2: number, tcre: Range): Range => ({
	best: (tcre.best * co2) / 1000,
	low: (tcre.low * co2) / 1000,
	high: (tcre.high * co2) / 1000
});

/**
 * Peak warming by TCRE alone: human-induced warming now plus TCRE times the
 * CO2 still to come. Warming "now" is the mean of year `now.year`, so it stands
 * for the middle of that year and half of the year's CO2 is still to come.
 * The range is that of TCRE only, not of the warming so far.
 */
export function tcrePeak(now: WarmingYear, history: readonly GlobalYear[], future: readonly number[], tcre: Range): Range & { co2: number } {
	const lastKnown = history.at(-1)!.year;
	const thatYear = emittedBetween(history, now.year, now.year);
	const since = lastKnown > now.year ? emittedBetween(history, now.year + 1, lastKnown) : 0;
	const co2 = thatYear / 2 + since + sum(future);
	const more = warmingFrom(co2, tcre);
	return { co2, best: now.mean + more.best, low: now.mean + more.low, high: now.mean + more.high };
}

// ---- the FaIR cross-check --------------------------------------------------

/** FaIR's calibration used observed emissions to the end of 2021; they are left alone. */
export const FIRST_EDITED_YEAR = 2022;

/**
 * Replace a scenario's CO2 by the record and then the sketched pathway. The
 * pathway is split between fossil and land-use CO2 in the proportions of the
 * last year of the record.
 */
export function fairEdits(history: readonly GlobalYear[], future: { years: readonly number[]; values: readonly number[] }, lastYear: number): EmissionsEdit[] {
	const known = history.filter((h) => h.year >= FIRST_EDITED_YEAR);
	const last = known.at(-1)!;
	if (future.years[0] !== last.year + 1) throw new Error('the pathway does not follow on from the record');
	const tail = Array.from({ length: lastYear - last.year }, (_, i) => future.values[i] ?? 0);
	const edit = (species: string, part: 'fossil' | 'landUse'): EmissionsEdit => ({
		kind: 'replace',
		species,
		from: FIRST_EDITED_YEAR,
		values: [...known.map((h) => h[part]), ...tail.map((v) => (v * last[part]) / last.total)]
	});
	return [edit('CO2 FFI', 'fossil'), edit('CO2 AFOLU', 'landUse')];
}

/**
 * The highest value of each ensemble member between two years. Members peak in
 * different years, so percentiles of these are not the peak of the percentile
 * lines. `members` is laid out member by member, as FaIR's `memberSeries`.
 */
export function memberPeaks(members: Float64Array, years: ArrayLike<number>, from: number, to: number): Float64Array {
	const steps = years.length;
	const first = from - years[0]!;
	const last = to - years[0]!;
	if (!(first >= 0 && last >= first && last < steps)) throw new Error(`${from}–${to} is not within the run`);
	return Float64Array.from({ length: members.length / steps }, (_, m) => {
		let peak = -Infinity;
		for (let t = first; t <= last; t += 1) peak = Math.max(peak, members[m * steps + t]!);
		return peak;
	});
}

/** CO2, natural forcing, and species with no forcing of their own in FaIR (NaN): those act through the aerosol and ozone entries. */
const NOT_OTHER = new Set(['CO2', 'CO2 FFI', 'CO2 AFOLU', 'Solar', 'Volcanic', 'Sulfur', 'BC', 'OC', 'NH3', 'NOx', 'VOC', 'CO', 'Equivalent effective stratospheric chlorine']);

/** FaIR species whose forcing is neither CO2's nor natural, for a `speciesForcing:A+B` output. */
export const nonCo2Species = (species: readonly string[]): string[] => species.filter((s) => !NOT_OTHER.has(s));
