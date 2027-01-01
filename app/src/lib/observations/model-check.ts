// The FaIR ensemble over the observed period, for comparison with observations.

import { fairService, periodSummary, type FairRun, type Period, type SeriesId } from '../models/fair';

/** The scenario only matters after the emissions history ends; the page says so. */
export const SCENARIO = 'ssp245';

/**
 * Run FaIR and ask for every calendar year as its own period: the model's
 * values are for the start of a year, while an observed annual mean is over
 * the whole of it. Each member's year is averaged before percentiles are taken.
 */
export function historicalRun(years: Period, decades: Period[]): Promise<FairRun> {
	const periods = Array.from({ length: years.to - years.from + 1 }, (_, i) => ({ from: years.from + i, to: years.from + i }));
	return fairService().run({ scenario: SCENARIO, outputs: ['warming', 'concentration:CO2'], periods: [...periods, ...decades] }, { supersede: 'observations' });
}

export interface AnnualPlume {
	years: number[];
	p5: number[];
	p17: number[];
	p50: number[];
	p83: number[];
	p95: number[];
}

/** A run's single-year means, by percentile. */
export function annualPlume(run: FairRun, id: SeriesId, { from, to }: Period): AnnualPlume {
	const years = Array.from({ length: to - from + 1 }, (_, i) => from + i);
	const at = (p: number) => years.map((y) => periodSummary(run, id, y, y)(p));
	return { years, p5: at(5), p17: at(17), p50: at(50), p83: at(83), p95: at(95) };
}
