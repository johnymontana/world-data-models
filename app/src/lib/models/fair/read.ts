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

/** One percentile of an output at the start of a year; NaN outside the run. */
export function valueAt(run: FairRun, id: SeriesId, year: number, percentile = 50): number {
	return bandAt(run, id, percentile)[year - run.years[0]!] ?? NaN;
}

/** The summary of a period named in the request (2081–2100 by default), by percentile. */
export function periodSummary(run: FairRun, id: SeriesId, from: number, to: number): (percentile: number) => number {
	const series = seriesOf(run, id);
	const period: PeriodSummary | undefined = series.periods.find((p) => p.from === from && p.to === to);
	if (!period) throw new Error(`the run has no summary of ${from}–${to}; add it to \`periods\``);
	return (percentile) => period.values[indexOf(series, percentile)]!;
}
