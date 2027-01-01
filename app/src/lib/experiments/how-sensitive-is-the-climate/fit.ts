// How well a pair of climate sensitivity and aerosol strength fits the
// temperature record. The measure was written down before the model was run over
// any pair: docs/features/experiments.md. Changing it means changing it there.

import { headlineDatasets, INDICATORS } from '../../observations/indicators';
import { align, lastComplete, periodMean, spread, type Aligned, type Years } from '../../observations/series';
import type { Dataset } from '../../observations/pack';

/** Forcing of a doubling of CO2, W m⁻²: IPCC AR6 WG1, section 7.3.2. ECS = DOUBLING / λ. */
export const DOUBLING = 3.93;
export const BASELINE: Years = { from: 1850, to: 1900 };
export const LATE: Years = { from: 2081, to: 2100 };

interface Range {
	min: number;
	max: number;
	step: number;
}
/** What the two sliders can be set to, which is also every pair that is judged. */
export const SENSITIVITY: Range = { min: 1.5, max: 6, step: 0.25 };
export const AEROSOL: Range = { min: 0, max: 2, step: 0.1 };

/** The values a slider stops at, without the rounding errors of repeated addition. */
export const stops = ({ min, max, step }: Range): number[] =>
	Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => Math.round((min + i * step) * 1000) / 1000);

/** A calendar year's mean is the average of its two ends, as in the FaIR service: one value fewer than the input. */
export const annualMeans = (atStarts: ArrayLike<number>): Float64Array => Float64Array.from({ length: atStarts.length - 1 }, (_, i) => (atStarts[i]! + atStarts[i + 1]!) / 2);

/** The two-layer model's answer to the two forcings it is driven by, one value per calendar year. */
export interface Responses {
	/** First calendar year. */
	start: number;
	/** To the total forcing. */
	total: Float64Array;
	/** To the aerosol forcing alone. */
	aerosol: Float64Array;
}

/**
 * Warming above 1850–1900 for the forcing `total + (factor − 1) × aerosol`.
 * The model is linear in its forcing, so the two answers add up the same way.
 */
export function warmingOf({ start, total, aerosol }: Responses, factor: number): Float64Array {
	const values = total.map((v, i) => v + (factor - 1) * aerosol[i]!);
	const base = meanOver(values, start, BASELINE);
	return values.map((v) => v - base);
}

export function meanOver(values: ArrayLike<number>, start: number, { from, to }: Years): number {
	if (from < start || to - start >= values.length) throw new Error(`no values for ${from}–${to}`);
	let sum = 0;
	for (let year = from; year <= to; year += 1) sum += values[year - start]!;
	return sum / (to - from + 1);
}

/** Ten years ending in `last`, the ten before, and so on back to 1850. Newest first. */
export function decadesTo(last: number): Years[] {
	const decades: Years[] = [];
	for (let to = last; to - 9 >= BASELINE.from; to -= 10) decades.push({ from: to - 9, to });
	return decades;
}

const rms = (values: readonly number[]): number => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);

export interface ObservedRecord {
	/** The IGCC mean of several datasets, above its own mean over 1850–1900. */
	mean: Aligned;
	/** HadCRUT5, ERA5 and JMA on the same baseline. */
	datasets: Aligned[];
	decades: { years: Years; value: number }[];
	/** Root mean square, over the decades two or more datasets cover, of the highest minus the lowest. °C. */
	spread: number;
	/** How many decades went into the spread. */
	compared: number;
}

const TEMPERATURE = INDICATORS.find((i) => i.id === 'temperature')!;
const MEAN = 'temperature-igcc';

export function readRecord(all: readonly Dataset[]): ObservedRecord {
	const aligned = align(all.filter((d) => d.info.indicator === TEMPERATURE.id), TEMPERATURE.alignment);
	const mean = aligned.find((d) => d.info.id === MEAN);
	if (!mean || mean.method !== 'direct') throw new Error('the observations pack has no multi-dataset mean from 1850');
	const datasets = headlineDatasets(TEMPERATURE, aligned);
	const decades = decadesTo(lastComplete(mean).year).map((years) => {
		const value = periodMean(mean.rows, years);
		if (value === null) throw new Error(`the multi-dataset mean has gaps in ${years.from}–${years.to}`);
		return { years, value };
	});
	const ranges = decades.flatMap(({ years }) => {
		const s = spread(datasets, (d) => periodMean(d.rows, years));
		return s && s.datasets.length >= 2 ? [s.high - s.low] : [];
	});
	return { mean, datasets, decades, spread: rms(ranges), compared: ranges.length };
}

/** Root-mean-square difference between model and record over the decades, °C. */
export const errorOf = (warming: ArrayLike<number>, start: number, record: Pick<ObservedRecord, 'decades'>): number =>
	rms(record.decades.map(({ years, value }) => meanOver(warming, start, years) - value));

export interface Pair {
	ecs: number;
	factor: number;
	error: number;
	close: boolean;
	/** Mean warming in 2081–2100 above 1850–1900, °C. */
	late: number;
	/** The same over the record's last ten years. */
	now: number;
	/** °C above 1850–1900 by calendar year. */
	warming: Float64Array;
}

/** Judge every pair of the grid. `responses` holds the model's answers by sensitivity. */
export function judge(responses: ReadonlyMap<number, Responses>, record: ObservedRecord): { pairs: Pair[]; best: Pair; close: Pair[] } {
	const pairs = [...responses].flatMap(([ecs, r]) =>
		stops(AEROSOL).map((factor): Pair => {
			const warming = warmingOf(r, factor);
			return { ecs, factor, warming, error: errorOf(warming, r.start, record), close: false, late: meanOver(warming, r.start, LATE), now: meanOver(warming, r.start, record.decades[0]!.years) };
		})
	);
	const best = pairs.reduce((a, b) => (b.error < a.error ? b : a));
	for (const pair of pairs) pair.close = pair.error <= best.error + record.spread;
	return { pairs, best, close: pairs.filter((p) => p.close) };
}

export const extent = (values: readonly number[]): [low: number, high: number] => [Math.min(...values), Math.max(...values)];
