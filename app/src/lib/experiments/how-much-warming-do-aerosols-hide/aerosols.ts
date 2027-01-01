// Cutting sulphur on two schedules, and the differences between runs, member by
// member. Pure, so that the tests need no page.

import { LAST_KEPT_YEAR, SPECIES } from '../../fair-explorer/pathway';
import type { EmissionsEdit, EmissionsTable, FairRun } from '../../models/fair';
import { percentileBands } from '../../models/percentiles';

/** The first year that may differ from the scenario. */
export const FIRST_CUT_YEAR = LAST_KEPT_YEAR + 1;
export const SULPHUR = SPECIES.sulfur;
export const CO2 = [SPECIES.fossil, SPECIES.landUse];
export const PERCENTILES = [5, 50, 95] as const;

export interface Schedule {
	/** What is left of the scenario's sulphur in the end, 0 to 1. */
	factor: number;
	/** The year from which the factor applies in full. It is phased in from 2026 in a straight line. */
	by: number;
}

/** Sulphur emissions under a schedule. Years up to 2026 are the scenario's, and so is every year at factor 1. */
export const sulphur = ({ years, series }: EmissionsTable, { factor, by }: Schedule): Float64Array =>
	series[SULPHUR]!.map((v, i) => v * (1 + (factor - 1) * Math.min(1, Math.max(0, (years[i]! - LAST_KEPT_YEAR) / (by - LAST_KEPT_YEAR)))));

/** Always an edit, also at factor 1: that the difference is then zero is a result, not a shortcut. */
export const sulphurEdits = (table: EmissionsTable, schedule: Schedule): EmissionsEdit[] => [
	{ kind: 'replace', species: SULPHUR, from: FIRST_CUT_YEAR, values: Array.from(sulphur(table, schedule).subarray(FIRST_CUT_YEAR - table.years[0]!)) }
];

/** No CO2 from 2027 on, everything else as in the scenario. */
export const noMoreCo2 = (table: EmissionsTable): EmissionsEdit[] =>
	CO2.map((species) => ({ kind: 'replace', species, from: FIRST_CUT_YEAR, values: Array<number>(table.years.length - (FIRST_CUT_YEAR - table.years[0]!)).fill(0) }));

export interface Extra {
	low: Float64Array;
	median: Float64Array;
	high: Float64Array;
}

/**
 * Warming of `a` less warming of `b`: taken for each member first, then the 5th,
 * 50th and 95th percentile. Differences of percentiles would mix members.
 */
export function difference(a: FairRun, b: FairRun): Extra {
	const [x, y] = [a, b].map((run) => {
		const members = run.series.warming?.members;
		if (!members) throw new Error('the run has no warming by member');
		return members;
	});
	const steps = a.years.length;
	const [low, median, high] = percentileBands(x!.map((v, i) => v - y![i]!), x!.length / steps, steps, PERCENTILES);
	return { low: low!, median: median!, high: high! };
}

/** The first year from which `a` is above `b` up to the last year given; null if it is not in the end. */
export function overtakes(years: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>, until: number): number | null {
	let since: number | null = null;
	for (let i = 0; i < years.length && years[i]! <= until; i += 1) {
		if (!(a[i]! > b[i]!)) since = null;
		else since ??= years[i]!;
	}
	return since;
}

/** The year in which a series is highest, up to the last year given. */
export function peak(years: ArrayLike<number>, values: ArrayLike<number>, until: number): { year: number; value: number } {
	let at = 0;
	for (let i = 1; i < years.length && years[i]! <= until; i += 1) if (values[i]! > values[at]!) at = i;
	return { year: years[at]!, value: values[at]! };
}
