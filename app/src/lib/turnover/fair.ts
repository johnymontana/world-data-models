// A change in emissions as an edit for FaIR, and the comparison it gives.

import { memberDifference, periodPercentiles, type MemberSeries } from '../fair-explorer/statistics';
import type { EmissionsEdit, EmissionsTable, FairRequest, FairRun } from '../models/fair';
import type { PackIdentity } from '../packs/verified';
import type { NewRun } from '../session';
import { BASE_YEAR, LAST_YEAR, type Change, type Equipment, type Turnover } from './turnover';

export const FOSSIL = 'CO2 FFI';
/** Warming is compared over these years, as in the assessed tables. */
export const PERIOD = { from: 2081, to: 2100 };
const PERCENTILES = [5, 50, 95];

/** What both runs of a comparison ask for. */
export const COMPARISON = { outputs: ['warming'], memberSeries: ['warming'], periods: [PERIOD] } satisfies Partial<FairRequest>;

/** A scenario's fossil CO2 in Gt a year, from the year after the base year to the last. */
export function scenarioFossil({ years, series }: EmissionsTable): number[] {
	const start = years.indexOf(BASE_YEAR + 1);
	const values = series[FOSSIL];
	if (start < 0 || !values || years[start + LAST_YEAR - BASE_YEAR - 1] !== LAST_YEAR) throw new Error(`the scenario has no ${FOSSIL} for ${BASE_YEAR + 1}–${LAST_YEAR}`);
	return Array.from(values.subarray(start, start + LAST_YEAR - BASE_YEAR));
}

/**
 * The scenario's fossil CO2 plus the difference that the change makes, with the
 * same growth in both. Years after the last are the scenario's own. Without a
 * change the values are the scenario's, bit for bit.
 */
export function turnoverEdit(scenario: readonly number[], changed: Turnover, unchanged: Turnover): EmissionsEdit {
	const values = scenario.map((v, i) => v + (changed.emissions[i + 1]! - unchanged.emissions[i + 1]!) / 1000);
	return { kind: 'replace', species: FOSSIL, from: BASE_YEAR + 1, values };
}

/** The first year in which the change takes away more than all the fossil CO2 of the scenario; null if none. */
export function cutsTooMuch(scenario: readonly number[], edit: EmissionsEdit): number | null {
	if (edit.kind !== 'replace') return null;
	const at = scenario.findIndex((v, i) => v > 0 && edit.values[i]! < 0);
	return at < 0 ? null : edit.from + at;
}

const members = (run: FairRun): MemberSeries => ({ data: run.series.warming!.members!, members: run.inputs.members.count, steps: run.years.length, startYear: run.years[0]! });

export interface Comparison {
	/** With the change minus without, member by member, °C. */
	difference: MemberSeries;
	/** 5th, 50th and 95th percentile of the members' mean difference over `PERIOD`. */
	period: number[];
	/** Every member, every year. */
	zero: boolean;
}

export function compareRuns(changed: FairRun, unchanged: FairRun): Comparison {
	const difference = memberDifference(members(changed), members(unchanged));
	return { difference, period: periodPercentiles(difference, PERIOD.from, PERIOD.to, PERCENTILES), zero: difference.data.every((v) => v === 0) };
}

export interface Settings {
	/** Id of the case whose defaults were the start. */
	case: string;
	equipment: Equipment;
	change: Change;
}

/** The comparison as one record: the run with the change, what it was made from, and its difference from the plain scenario. */
export function describeComparison(run: NewRun, { period }: Comparison, settings: Settings, pack: PackIdentity): NewRun {
	return {
		...run,
		inputs: { ...run.inputs, turnover: settings },
		packs: [...run.packs, pack],
		summary: [...run.summary, ...PERCENTILES.map((q, i) => ({ name: `warming difference from the scenario ${PERIOD.from}-${PERIOD.to} p${q}`, value: period[i]!, unit: '°C' }))]
	};
}
