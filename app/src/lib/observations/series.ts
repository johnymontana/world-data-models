// Putting datasets with different baselines on one, and summarising them.
// Pure functions: the page shows their results, and the method in words.

import { licenceLabel } from '../packs/licence';
import type { AnnualPlume } from './model-check';
import type { Dataset, Observation } from './pack';

/** Calendar years, both included. */
export interface Years {
	from: number;
	to: number;
}

export const span = ({ from, to }: Years): string => (from === to ? `${from}` : `${from}–${to}`);

/** The mean over a period, or null unless every year of it is there and complete. */
export function periodMean(rows: readonly Observation[], { from, to }: Years): number | null {
	const inside = rows.filter((r) => r.complete && r.year >= from && r.year <= to);
	return inside.length === to - from + 1 ? inside.reduce((sum, r) => sum + r.value, 0) / inside.length : null;
}

/** How a dataset was put on the common baseline. */
export type Method =
	/** Shown as published. */
	| 'published'
	/** It covers the baseline period: its own mean there was subtracted. */
	| 'direct'
	/** It does not: it was shifted to agree, over the overlap period, with that of the anchor. */
	| 'overlap';

export interface Aligned extends Dataset {
	method: Method;
	/** Added to every published value. */
	offset: number;
	/** The rows on the common baseline. */
	rows: Observation[];
}

export interface Alignment {
	baseline: Years;
	/** Used for datasets that do not cover the baseline period. */
	overlap: Years;
	/** The dataset those are shifted to agree with. Default: the average of all that cover the baseline period. */
	anchor?: string;
}

function shift(dataset: Dataset, offset: number, method: Method): Aligned {
	const move = (v: number | null) => (v === null ? null : v + offset);
	return { info: dataset.info, method, offset, rows: dataset.rows.map((r) => ({ ...r, value: r.value + offset, lower: move(r.lower), upper: move(r.upper) })) };
}

/**
 * Put datasets on a common baseline. One that covers every year of the
 * baseline period has its own mean over the period subtracted. Any other is
 * shifted so that its mean over the overlap period equals that of the anchor: one
 * named dataset, or the average of those that do cover the baseline. Omit a
 * series if it needs an overlap but either side of that comparison is missing.
 *
 * Published ranges move with the values. They do not grow by the uncertainty
 * of the offset.
 */
export function align(datasets: readonly Dataset[], alignment: Alignment | null): Aligned[] {
	if (!alignment) return datasets.map((d) => shift(d, 0, 'published'));
	const { baseline, overlap, anchor: named } = alignment;
	const direct = new Map<Dataset, Aligned>();
	for (const d of datasets) {
		const mean = periodMean(d.rows, baseline);
		if (mean !== null) direct.set(d, shift(d, -mean, 'direct'));
	}
	const anchors = [...direct.values()].filter((d) => !named || d.info.id === named).map((d) => periodMean(d.rows, overlap)).filter((m) => m !== null);
	const anchor = anchors.length ? anchors.reduce((sum, m) => sum + m, 0) / anchors.length : null;
	return datasets.flatMap((d) => {
		const done = direct.get(d);
		if (done) return [done];
		const own = periodMean(d.rows, overlap);
		return own === null || anchor === null ? [] : [shift(d, anchor - own, 'overlap')];
	});
}

export const valueIn = (d: Aligned, year: number): number | null => d.rows.find((r) => r.complete && r.year === year)?.value ?? null;

export const lastComplete = (d: Aligned): Observation => {
	const row = d.rows.findLast((r) => r.complete);
	if (!row) throw new Error(`${d.info.id} has no complete year`);
	return row;
};

/** The value of the year still running, if the file has one. */
export const running = (d: Aligned): Observation | null => d.rows.findLast((r) => !r.complete) ?? null;

/** The mean of several datasets' values with the lowest and highest. The range is their disagreement, not a confidence interval. */
export interface Spread {
	mean: number;
	low: number;
	high: number;
	/** The datasets that went in. */
	datasets: Aligned[];
}

export function spread(datasets: readonly Aligned[], value: (d: Aligned) => number | null): Spread | null {
	const known = datasets.flatMap((d) => {
		const v = value(d);
		return v === null ? [] : [{ d, v }];
	});
	if (known.length === 0) return null;
	const values = known.map((k) => k.v);
	return { mean: values.reduce((a, b) => a + b, 0) / values.length, low: Math.min(...values), high: Math.max(...values), datasets: known.map((k) => k.d) };
}

/** The newest year that two datasets have, or that the only one has. Null for an empty headline. */
export function latestYear(datasets: readonly Aligned[]): number | null {
	const ends = datasets.map((d) => lastComplete(d).year).sort((a, b) => b - a);
	return ends[1] ?? ends[0] ?? null;
}

/** The ten years that end in the newest year two of the datasets have, so that a ten-year mean never rests on whichever finished first. */
export const latestDecade = (datasets: readonly Aligned[]): Years | null => {
	const to = latestYear(datasets);
	return to === null ? null : { from: to - 9, to };
};

/** Compare each complete annual headline after calibration with the model's range for that year. */
export function compareYears(headline: readonly Aligned[], model: Pick<AnnualPlume, 'years' | 'p5' | 'p95'>, after: number) {
	const outside: number[] = [];
	let compared = 0;
	for (const [i, year] of model.years.entries()) {
		if (year <= after) continue;
		const observed = spread(headline, (d) => valueIn(d, year));
		if (!observed) continue;
		compared++;
		if (observed.mean < model.p5[i]! || observed.mean > model.p95[i]!) outside.push(year);
	}
	return { compared, outside };
}

/** Each dataset's change from its own mean over `reference` to `year`. Needs no common baseline. */
export const changeSince = (d: Aligned, reference: Years, year: number): number | null => {
	const before = periodMean(d.rows, reference);
	const now = valueIn(d, year);
	return before === null || now === null ? null : now - before;
};

/** Datasets on one list of years, for a chart. A year that a dataset lacks, or has only in part, is NaN. */
export function onSharedYears(datasets: readonly Aligned[]): { years: number[]; values: number[][] } {
	const maps = datasets.map((d) => new Map(d.rows.filter((r) => r.complete).map((r) => [r.year, r.value])));
	const years = [...new Set(maps.flatMap((m) => [...m.keys()]))].sort((a, b) => a - b);
	return { years, values: maps.map((m) => years.map((y) => m.get(y) ?? NaN)) };
}

/** What the download holds: every row of every dataset, as published and on the common baseline. */
export function toCsv(datasets: readonly Aligned[], baseline: string): string {
	const cell = (v: string | number | null) => {
		const text = v === null ? '' : typeof v === 'number' ? String(Number(v.toFixed(6))) : v;
		return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
	};
	const head = ['dataset', 'year', 'value', 'lower', 'upper', 'unit', 'baseline', 'published_value', 'published_baseline', 'offset_added', 'status', 'version', 'licence', 'citation', 'source', 'licence_terms'];
	const lines = datasets.flatMap((d) => {
		const source = d.info.source.map((s) => s.url).join(' ');
		const terms = licenceLabel(d.info);
		return d.rows.map((r) => [
			d.info.title, r.year, r.value, r.lower, r.upper, d.info.unit, d.method === 'published' ? d.info.baseline : baseline,
			r.value - d.offset, d.info.baseline, d.offset, r.complete ? 'complete' : 'partial', d.info.version, d.info.licence.spdx, d.info.citation, source, terms
		]);
	});
	return [head, ...lines].map((line) => line.map(cell).join(',')).join('\n') + '\n';
}
