// Reading values out of a run without knowing its array layout.

import type { EnsembleSeries, FairRun, PeriodSummary, SeriesId } from './types';

function seriesOf(run: FairRun, id: SeriesId): EnsembleSeries {
	const series = run.series[id];
	if (!series) throw new Error(`the run has no "${id}"; add it to \`outputs\``);
	return series;
}

function indexOf(series: EnsembleSeries, percentile: number): number {
	const at = series.percentiles.indexOf(percentile);
	if (at < 0) throw new Error(`the run has no ${percentile}th percentile of "${series.id}"`);
	return at;
}

/** One percentile of an output over time, aligned with `run.years`. */
export function bandAt(run: FairRun, id: SeriesId, percentile: number): Float64Array<ArrayBuffer> {
	const series = seriesOf(run, id);
	return series.bands[indexOf(series, percentile)]!;
}

/**
 * One percentile of an output at a time in years; NaN outside the run.
 *
 * Values are at the start of each year, so 2050 is the start of 2050 and
 * 2050.5 lies halfway on the straight line from there to the start of 2051.
 */
export function valueAt(run: FairRun, id: SeriesId, year: number, percentile = 50): number {
	const values = bandAt(run, id, percentile);
	const at = year - run.years[0]!;
	const before = Math.floor(at);
	const low = values[before] ?? NaN;
	if (before === at) return low;
	const high = values[before + 1] ?? NaN;
	return low * (1 - (at - before)) + high * (at - before);
}

/** The summary of a period named in the request (2081–2100 by default), by percentile. */
export function periodSummary(run: FairRun, id: SeriesId, from: number, to: number): (percentile: number) => number {
	const series = seriesOf(run, id);
	const period: PeriodSummary | undefined = series.periods.find((p) => p.from === from && p.to === to);
	if (!period) throw new Error(`the run has no summary of ${from}–${to}; add it to \`periods\``);
	return (percentile) => period.values[indexOf(series, percentile)]!;
}

/** Members whose results have ceased to be physical by the start of this year. */
export function affectedBy(run: FairRun, year: number): number {
	return run.domain.changes.findLast((change) => change.year <= year)?.count ?? 0;
}
