// What the explorer works out from the members' own series. Series are laid
// out member by member, `[member * steps + step]`, sampled at the start of
// each year from `startYear`, as `EnsembleSeries.members` is.

import { percentileBands, percentilesOf, periodMeans } from '../models/percentiles';

export interface MemberSeries {
	data: Float64Array;
	members: number;
	steps: number;
	startYear: number;
}

/** Length of the average that defines a level of global warming, years (AR6 WG1 SPM footnote 26). */
export const WINDOW = 20;

/** Mean of every member over each 20-year period starting in `first`..`last`, `[member * periods + period]`. */
export function runningMeans({ data, members, steps, startYear }: MemberSeries, first: number, last: number): Float64Array<ArrayBuffer> {
	const periods = last - first + 1;
	if (first < startYear || periods < 1 || last + WINDOW > startYear + steps - 1) throw new Error(`20-year periods from ${first} to ${last} are outside the run`);
	const out = new Float64Array(members * periods);
	for (let m = 0; m < members; m += 1) {
		const at = m * steps + first - startYear;
		// A year's mean is the average of its two ends.
		let sum = 0;
		for (let k = 0; k < WINDOW; k += 1) sum += (data[at + k]! + data[at + k + 1]!) / 2;
		for (let p = 0; p < periods; p += 1) {
			if (p > 0) sum += (data[at + p + WINDOW - 1]! + data[at + p + WINDOW]! - data[at + p - 1]! - data[at + p]!) / 2;
			out[m * periods + p] = sum / WINDOW;
		}
	}
	return out;
}

export interface Crossing {
	level: number;
	/** First year of the first 20-year period above the level, for the median and the ends of the 5–95% range; null if not reached. */
	median: number | null;
	/** From the 95th percentile: the earliest. */
	earliest: number | null;
	/** From the 5th percentile: the latest. */
	latest: number | null;
	/** Share of members with any 20-year mean above the level. */
	share: number;
}

/**
 * When warming levels are crossed, by AR6's definition: the first 20-year
 * period whose mean exceeds the level. `lastYear` is the last year a period
 * may include. The percentiles are those of the members' 20-year means.
 */
export function crossings(series: MemberSeries, levels: readonly number[], lastYear: number): Crossing[] {
	const first = 1850;
	const last = lastYear - WINDOW + 1;
	const periods = last - first + 1;
	const means = runningMeans(series, first, last);
	const [p5, p50, p95] = percentileBands(means, series.members, periods, [5, 50, 95]);
	return levels.map((level) => {
		const start = (band: Float64Array) => {
			const at = band.findIndex((v) => v > level);
			return at < 0 ? null : first + at;
		};
		let reached = 0;
		for (let m = 0; m < series.members; m += 1) if (means.subarray(m * periods, (m + 1) * periods).some((v) => v > level)) reached += 1;
		return { level, median: start(p50!), earliest: start(p95!), latest: start(p5!), share: reached / series.members };
	});
}

/** The middle of a 20-year period that starts in `start`: 2031 for 2021–2040. */
export const midpoint = (start: number): number => start + WINDOW / 2;

/** `a − b`, member by member and year by year. Both must come from the same members in the same order. */
export function memberDifference(a: MemberSeries, b: MemberSeries): MemberSeries {
	if (a.data.length !== b.data.length || a.members !== b.members || a.startYear !== b.startYear) throw new Error('the runs do not have the same members and years');
	return { ...a, data: a.data.map((v, i) => v - b.data[i]!) };
}

/** Percentiles of the members' means over calendar years `from`..`to`. */
export const periodPercentiles = (s: MemberSeries, from: number, to: number, percentiles: readonly number[]): number[] =>
	percentilesOf(memberPeriodMeans(s, from, to), percentiles);

export const memberPeriodMeans = (s: MemberSeries, from: number, to: number): Float64Array<ArrayBuffer> => periodMeans(s.data, s.members, s.steps, s.startYear, from, to);

export const bands = (s: MemberSeries, percentiles: readonly number[]): Float64Array<ArrayBuffer>[] => percentileBands(s.data, s.members, s.steps, percentiles);

/** Only the members listed. */
export function subset(s: MemberSeries, keep: readonly number[]): MemberSeries {
	const data = new Float64Array(keep.length * s.steps);
	keep.forEach((m, i) => data.set(s.data.subarray(m * s.steps, (m + 1) * s.steps), i * s.steps));
	return { ...s, data, members: keep.length };
}

/** Pearson's correlation. */
export function correlation(x: ArrayLike<number>, y: ArrayLike<number>): number {
	const n = x.length;
	let mx = 0;
	let my = 0;
	for (let i = 0; i < n; i += 1) {
		mx += x[i]! / n;
		my += y[i]! / n;
	}
	let xy = 0;
	let xx = 0;
	let yy = 0;
	for (let i = 0; i < n; i += 1) {
		const dx = x[i]! - mx;
		const dy = y[i]! - my;
		xy += dx * dy;
		xx += dx * dx;
		yy += dy * dy;
	}
	return xy / Math.sqrt(xx * yy);
}
