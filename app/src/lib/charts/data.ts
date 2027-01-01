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

/** Join a plume's arrays into rows within the domain. Arrays of different length are a mistake, not a gap. */
export function plumeRows(x: ArrayLike<number>, median: ArrayLike<number>, bands: readonly Band[], domain?: Domain): PlumeRow[] {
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

export function plumeTable(rows: readonly PlumeRow[], bands: readonly Band[], xLabel: string, medianLabel: string, format: (value: number) => string): TableData {
	return {
		columns: [xLabel, medianLabel, ...bands.map((b) => b.label)],
		rows: rows.map((r) => [r.x, format(r.median), ...r.bands.map((b) => `${format(b.low)} to ${format(b.high)}`)])
	};
}

/** What the chart shows, in a sentence: the accessible description when the page gives none. */
export function describePlume(rows: readonly PlumeRow[], bands: readonly Band[], unit: string, format: (value: number) => string): string {
	const first = rows[0];
	const last = rows.at(-1);
	if (!first || !last) return 'No data.';
	const ranges = bands.map((b, i) => `${b.label} range ${format(last.bands[i]!.low)} to ${format(last.bands[i]!.high)} ${unit}`);
	return `The median goes from ${format(first.median)} ${unit} in ${first.x} to ${format(last.median)} ${unit} in ${last.x}${ranges.length > 0 ? `, ${ranges.join(', ')}` : ''}.`;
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
