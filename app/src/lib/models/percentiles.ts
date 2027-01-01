// Statistics over an ensemble, used inside model workers.
//
// Series are flat arrays laid out member by member: `[member * steps + step]`.

/**
 * Percentiles (0–100) across members at every step: one array per percentile.
 *
 * Linear interpolation between order statistics, the default of
 * `numpy.percentile` (Hyndman and Fan's type 7). A step with a NaN in any
 * member is NaN, as in NumPy.
 */
export function percentileBands(data: Float64Array, members: number, steps: number, percentiles: readonly number[]): Float64Array<ArrayBuffer>[] {
	if (members < 1 || data.length !== members * steps) throw new Error(`expected ${members} × ${steps} values, got ${data.length}`);
	const bands = percentiles.map(() => new Float64Array(steps));
	const column = new Float64Array(members);
	for (let t = 0; t < steps; t += 1) {
		for (let m = 0; m < members; m += 1) column[m] = data[m * steps + t]!;
		// Typed arrays sort numerically, with NaN last.
		column.sort();
		bands.forEach((band, k) => (band[t] = sortedPercentile(column, percentiles[k]!)));
	}
	return bands;
}

/** Percentiles of one value per member. */
export function percentilesOf(values: Float64Array, percentiles: readonly number[]): number[] {
	const sorted = values.slice().sort();
	return percentiles.map((p) => sortedPercentile(sorted, p));
}

function sortedPercentile(sorted: Float64Array, p: number): number {
	const last = sorted.length - 1;
	if (Number.isNaN(sorted[last])) return NaN;
	const h = (last * p) / 100;
	const low = Math.floor(h);
	const a = sorted[low]!;
	return a + (h - low) * (sorted[Math.min(low + 1, last)]! - a);
}

/**
 * Mean of each member over calendar years `from`..`to`, for a series sampled
 * at the start of each year. A year's mean is the average of its two ends, so
 * the samples from `from` to `to + 1` are averaged with half weight on the
 * first and last, as fair-calibrate does. `startYear`, `from` and `to` are
 * whole years.
 */
export function periodMeans(data: Float64Array, members: number, steps: number, startYear: number, from: number, to: number): Float64Array<ArrayBuffer> {
	if (![startYear, from, to].every(Number.isInteger)) throw new Error(`a period is in whole years, not ${from}–${to} of a series from ${startYear}`);
	const first = from - startYear;
	const last = to + 1 - startYear;
	if (!(first >= 0 && last > first && last < steps)) throw new Error(`the period ${from}–${to} is outside ${startYear}–${startYear + steps - 2}`);
	const means = new Float64Array(members);
	for (let m = 0; m < members; m += 1) {
		const at = m * steps;
		let sum = 0;
		for (let t = first; t <= last; t += 1) sum += (t === first || t === last ? 0.5 : 1) * data[at + t]!;
		means[m] = sum / (last - first);
	}
	return means;
}
