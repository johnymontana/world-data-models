// Warming against cumulative CO2: how straight the line is, and where the
// assessed budgets lie on it. Pure, so that the tests need no page.
//
// A run's warming is a value at the start of each year. Cumulative CO2 is
// therefore counted to the start of the year as well: everything emitted from
// 1850 to the end of the year before.

import { LIMITS, type Assessment, type Limit } from '../../budget/packs';
import type { EmissionsEdit, EmissionsTable } from '../../models/fair';

export const FFI = 'CO2 FFI';
export const AFOLU = 'CO2 AFOLU';
export const SCENARIOS = ['ssp119', 'ssp126', 'ssp245', 'ssp370', 'ssp585'] as const;
export const SAME_OTHERS = 'ssp245';
/** The scenarios share their past up to 2021. */
export const FIRST_OWN_YEAR = 2022;
export const START = 1850;
/** AR6 counts its budgets from the start of this year, and so does the straight line here. */
export const COUNT_FROM = 2020;
export const END = 2100;

/** GtCO2 emitted from 1850 to the start of each year START..END, fossil fuels, industry and land use. */
export function cumulativeCo2({ years, series }: EmissionsTable): Float64Array {
	const first = years[0]!;
	const out = new Float64Array(END - START + 1);
	for (let year = START; year < END; year += 1) out[year - START + 1] = out[year - START]! + series[FFI]![year - first]! + series[AFOLU]![year - first]!;
	return out;
}

/** A scenario's CO2 from 2022 on, to put in place of another's. */
export const co2Edits = ({ years, series }: EmissionsTable): EmissionsEdit[] =>
	[FFI, AFOLU].map((species) => ({ kind: 'replace', species, from: FIRST_OWN_YEAR, values: Array.from(series[species]!.subarray(FIRST_OWN_YEAR - years[0]!)) }));

export interface Path {
	id: string;
	label: string;
	/** GtCO2 since 1850 at the start of each year START..END. */
	emitted: Float64Array;
	/** Median warming above 1850–1900 at the same moments, °C. */
	warming: Float64Array;
}

export interface Line {
	/** The year whose start ends the line: when cumulative CO2 is highest, at the latest 2100. */
	until: number;
	/** GtCO2 from the start of 2020 to then. */
	emitted: number;
	/** °C per 1000 GtCO2 between the two ends. */
	slope: number;
	/** The largest distance of the warming from the straight line between the ends, with its sign, °C. */
	bend: number;
	bendYear: number;
}

/** How straight a path is from the start of 2020 until it stops adding CO2. */
export function straightness({ emitted, warming }: Pick<Path, 'emitted' | 'warming'>): Line {
	const a = COUNT_FROM - START;
	let b = a;
	for (let i = a; i < emitted.length; i += 1) if (emitted[i]! > emitted[b]!) b = i;
	if (b === a) throw new Error(`this path adds no CO2 after ${COUNT_FROM}`);
	const slope = (warming[b]! - warming[a]!) / (emitted[b]! - emitted[a]!);
	let [bend, at] = [0, a];
	for (let i = a; i <= b; i += 1) {
		const off = warming[i]! - (warming[a]! + slope * (emitted[i]! - emitted[a]!));
		if (Math.abs(off) > Math.abs(bend)) [bend, at] = [off, i];
	}
	return { until: START + b, emitted: emitted[b]! - emitted[a]!, slope: slope * 1000, bend, bendYear: START + at };
}

/** GtCO2 emitted from the start of 2020 until the median first reaches a limit, between the year starts by proportion; null if it does not by 2100. */
export function emittedAt({ emitted, warming }: Pick<Path, 'emitted' | 'warming'>, limit: number): { year: number; co2: number } | null {
	const a = COUNT_FROM - START;
	for (let i = a + 1; i < warming.length; i += 1) {
		if (warming[i]! < limit) continue;
		const part = (limit - warming[i - 1]!) / (warming[i]! - warming[i - 1]!);
		return { year: START + i - 1, co2: emitted[i - 1]! + part * (emitted[i]! - emitted[i - 1]!) - emitted[a]! };
	}
	return null;
}

export interface Bar {
	limit: Limit;
	/** GtCO2 since 1850 at which the budget is used up, for an 83, 50 and 17 % chance of staying below the limit. */
	safe: number;
	even: number;
	risky: number;
}

/** Puts an assessment's budgets on the chart's axis. `before` is the CO2 emitted from 1850 to the start of the year it counts from. */
export function budgetBars({ likelihoods, budgets }: Assessment, before: number): Bar[] {
	const at = (limit: Limit, likelihood: number) => {
		const value = budgets[limit][likelihoods.indexOf(likelihood)];
		if (value === undefined) throw new Error(`no budget for ${limit} °C at ${likelihood} %`);
		return before + value;
	};
	return LIMITS.map((limit) => ({ limit, safe: at(limit, 83), even: at(limit, 50), risky: at(limit, 17) }));
}
