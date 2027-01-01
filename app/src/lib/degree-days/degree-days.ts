// Heating and cooling degree days from daily mean temperature.
//
//   HDD = Σ max(0, base − T)      CDD = Σ max(0, T − base)
//
// over the days of a calendar year, in °C days. These are the definitions of
// xclim's heating_degree_days and cooling_degree_days, which the tests compare
// with. A year with a missing day has no value: it is never filled.

export interface YearlyDegreeDays {
	years: number[];
	/** °C days, one per year. NaN for a year with a missing day. */
	heating: Float64Array;
	cooling: Float64Array;
	/** The years without a value, and how many of their days are missing. */
	incomplete: { year: number; missingDays: number }[];
}

const daysIn = (year: number): number => (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;

/**
 * @param time One date per value, `YYYY-MM-DD`, in order and without repeats.
 * @param temperature Daily means in °C, NaN for a missing one.
 * @param base Base temperature in °C.
 */
export function yearlyDegreeDays(time: ArrayLike<string>, temperature: ArrayLike<number>, base: number): YearlyDegreeDays {
	if (time.length !== temperature.length) throw new Error(`${temperature.length} temperatures for ${time.length} days`);
	if (!Number.isFinite(base)) throw new Error('the base temperature is not a number');
	const byYear = new Map<number, { heating: number; cooling: number; days: number }>();
	for (let i = 0; i < time.length; i += 1) {
		const year = Number(time[i]!.slice(0, 4));
		let sum = byYear.get(year);
		if (!sum) byYear.set(year, (sum = { heating: 0, cooling: 0, days: 0 }));
		const t = temperature[i]!;
		if (!Number.isFinite(t)) continue;
		sum.days += 1;
		sum.heating += Math.max(0, base - t);
		sum.cooling += Math.max(0, t - base);
	}
	const sums = [...byYear];
	const value = (kind: 'heating' | 'cooling') => Float64Array.from(sums, ([year, sum]) => (sum.days === daysIn(year) ? sum[kind] : NaN));
	return {
		years: sums.map(([year]) => year),
		heating: value('heating'),
		cooling: value('cooling'),
		incomplete: sums.filter(([year, sum]) => sum.days !== daysIn(year)).map(([year, sum]) => ({ year, missingDays: daysIn(year) - sum.days }))
	};
}

/** First and last year, both included. */
export type Period = readonly [number, number];

/** The mean over a period, or NaN unless every one of its years has a value. */
export function periodMean(years: readonly number[], values: ArrayLike<number>, [from, to]: Period): number {
	let sum = 0;
	for (let year = from; year <= to; year += 1) sum += values[years.indexOf(year)] ?? NaN;
	return sum / (to - from + 1);
}

/** Lowest, middle and highest of the models that have a value, each model counted once. Null for fewer than two. */
export function spread(values: readonly number[]): { lowest: number; median: number; highest: number } | null {
	const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
	if (sorted.length < 2) return null;
	const middle = (sorted.length - 1) / 2;
	return { lowest: sorted[0]!, median: (sorted[Math.floor(middle)]! + sorted[Math.ceil(middle)]!) / 2, highest: sorted.at(-1)! };
}
