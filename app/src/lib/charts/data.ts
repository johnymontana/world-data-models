// Shaping series for the charts and their tables. Pure, so it can be tested.

/** A chart's horizontal extent, both ends included. */
export type Domain = [number, number];

export interface Band {
	/** For the legend and the table: `5–95%`. */
	label: string;
	low: ArrayLike<number>;
	high: ArrayLike<number>;
}

/** A line to compare with, with its own x values: observations, another scenario. */
export interface ReferenceSeries {
	label: string;
	x: ArrayLike<number>;
	y: ArrayLike<number>;
	/** Default: the neutral reference colour, dashed. */
	colour?: string;
}

/** An assessed range over a span of x, such as AR6's for 2081–2100. */
export interface ReferenceRange {
	label: string;
	from: number;
	to: number;
	low: number;
	high: number;
	/** The central estimate, if there is one. */
	mid?: number;
}

export interface CategorySeries {
	label: string;
	/** One value per entry of `x`. */
	values: ArrayLike<number>;
	/** Default: `seriesColour` by position. Set it when the same thing appears in several charts. */
	colour?: string;
}

export interface LegendItem {
	label: string;
	colour: string;
	mark: 'line' | 'dashed' | 'area' | 'outline';
	/** For an area: how strongly it is filled. */
	opacity?: number;
}

export interface TableData {
	columns: string[];
	/** The first cell of each row is its heading. */
	rows: (string | number)[][];
}

export interface PlumeRow {
	x: number;
	median: number;
	bands: { low: number; high: number }[];
}

function sameLength(what: string, expected: number, values: ArrayLike<number>): void {
	if (values.length !== expected) throw new Error(`${what} has ${values.length} values for ${expected} x positions`);
}

/** What a plume has room for: the fills of more bands, one over the other, cannot be told apart. */
export const MAX_BANDS = 2;

/** Join a plume's arrays into rows within the domain. Arrays of different length are a mistake, not a gap, and so are too many bands. */
export function plumeRows(x: ArrayLike<number>, median: ArrayLike<number>, bands: readonly Band[], domain?: Domain): PlumeRow[] {
	if (bands.length > MAX_BANDS) throw new Error(`a plume has at most ${MAX_BANDS} bands, not ${bands.length}: ${bands.map((b) => b.label).join(', ')}`);
	sameLength('the median', x.length, median);
	for (const band of bands) {
		sameLength(`${band.label} (low)`, x.length, band.low);
		sameLength(`${band.label} (high)`, x.length, band.high);
	}
	const rows: PlumeRow[] = [];
	for (let i = 0; i < x.length; i += 1) {
		const at = x[i]!;
		if (domain && (at < domain[0] || at > domain[1])) continue;
		rows.push({ x: at, median: median[i]!, bands: bands.map((b) => ({ low: b.low[i]!, high: b.high[i]! })) });
	}
	return rows;
}

/** A reference series within the domain, as points by x. */
export interface ReferencePoints {
	label: string;
	colour?: string;
	points: { x: number; y: number }[];
}

export function referencePoints(series: readonly ReferenceSeries[], domain?: Domain): ReferencePoints[] {
	return series.map(({ label, colour, x, y }) => {
		sameLength(label, x.length, y);
		const points = Array.from({ length: x.length }, (_, i) => ({ x: x[i]!, y: y[i]! }));
		return { label, colour, points: domain ? points.filter((p) => p.x >= domain[0] && p.x <= domain[1]) : points };
	});
}

/** The plume and the reference series at one x. Either may have no value there. */
export interface PlumeReadout {
	x: number;
	plume: PlumeRow | undefined;
	/** One per reference series. */
	references: (number | undefined)[];
}

/** One readout for every x that the plume or a reference series has, in order of x. */
export function plumeReadouts(rows: readonly PlumeRow[], references: readonly ReferencePoints[]): PlumeReadout[] {
	const plume = new Map(rows.map((r) => [r.x, r]));
	// The table and the readout have one cell per series at each x. Refuse
	// a second point there before it can silently replace the first.
	const values = references.map(({ label, points }) => {
		const byX = new Map<number, number>();
		for (const { x, y } of points) {
			if (byX.has(x)) throw new Error(`${label} repeats x = ${x}`);
			byX.set(x, y);
		}
		return byX;
	});
	const at = new Set([...plume.keys(), ...values.flatMap((v) => [...v.keys()])]);
	return [...at].sort((a, b) => a - b).map((x) => ({ x, plume: plume.get(x), references: values.map((v) => v.get(x)) }));
}

export function plumeTable(
	rows: readonly PlumeRow[],
	bands: readonly Band[],
	references: readonly ReferencePoints[],
	xLabel: string,
	medianLabel: string,
	format: (value: number) => string
): TableData {
	return {
		columns: [xLabel, medianLabel, ...bands.map((b) => b.label), ...references.map((s) => s.label)],
		rows: plumeReadouts(rows, references).map(({ x, plume, references: values }) => [
			x,
			format(plume?.median ?? NaN),
			...bands.map((_, i) => (plume ? `${format(plume.bands[i]!.low)} to ${format(plume.bands[i]!.high)}` : format(NaN))),
			...values.map((v) => format(v ?? NaN))
		])
	};
}

/** What the chart shows, in a few sentences: the accessible description when the page gives none. */
export function describePlume(
	rows: readonly PlumeRow[],
	bands: readonly Band[],
	references: readonly ReferencePoints[],
	unit: string,
	format: (value: number) => string
): string {
	const sentences: string[] = [];
	const first = rows[0];
	const last = rows.at(-1);
	if (first && last) {
		const ranges = bands.map((b, i) => `${b.label} range ${format(last.bands[i]!.low)} to ${format(last.bands[i]!.high)} ${unit}`);
		sentences.push(`The median goes from ${format(first.median)} ${unit} in ${first.x} to ${format(last.median)} ${unit} in ${last.x}${ranges.length > 0 ? `, ${ranges.join(', ')}` : ''}.`);
	}
	for (const { label, points } of references) {
		const known = points.filter((p) => Number.isFinite(p.y));
		const from = known[0];
		const to = known.at(-1);
		if (from && to) sentences.push(`For comparison, ${label}: ${format(from.y)} ${unit} in ${from.x} to ${format(to.y)} ${unit} in ${to.x}.`);
	}
	return sentences.join(' ') || 'No data.';
}

export interface SeriesRow {
	x: number | string;
	series: string;
	value: number;
}

/** One row per x and series, in series order, as stacks need them. */
export function seriesRows(x: ArrayLike<number | string>, series: readonly CategorySeries[], domain?: Domain): SeriesRow[] {
	return series.flatMap(({ label, values }) => {
		sameLength(label, x.length, values);
		return Array.from({ length: x.length }, (_, i) => ({ x: x[i]!, series: label, value: values[i]! })).filter(
			(r) => !domain || typeof r.x === 'string' || (r.x >= domain[0] && r.x <= domain[1])
		);
	});
}

export function seriesTable(rows: readonly SeriesRow[], series: readonly CategorySeries[], xLabel: string, format: (value: number) => string): TableData {
	const byX = new Map<number | string, Map<string, number>>();
	for (const row of rows) {
		if (!byX.has(row.x)) byX.set(row.x, new Map());
		byX.get(row.x)!.set(row.series, row.value);
	}
	return {
		columns: [xLabel, ...series.map((s) => s.label)],
		rows: [...byX].map(([x, values]) => [x, ...series.map((s) => format(values.get(s.label) ?? NaN))])
	};
}

/** The default number format: fixed digits, a real minus sign, and a dash for a missing value. */
export const fixed =
	(digits: number) =>
	(value: number): string =>
		Number.isFinite(value) ? value.toFixed(digits).replace(/^-(?=0(\.0*)?$)/, '').replace('-', '−') : '–';
