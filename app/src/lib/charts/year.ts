// Use only the rows inside the chart domain. Multiple series can share a year.
import type { PlumeRow, SeriesRow } from './data';

export interface YearMarker {
	year: number;
	requested: number;
	values: { label: string; value: number }[];
}

/** Keep the shared year untouched. A shorter chart marks its nearest sample and says which one. */
export function yearMarker(
	rows: readonly (PlumeRow | SeriesRow)[],
	requested: number | undefined,
	medianLabel = 'Median'
): YearMarker | undefined {
	if (requested === undefined || !Number.isSafeInteger(requested)) return;
	let year: number | undefined;
	for (const { x } of rows) {
		if (typeof x !== 'number' || !Number.isSafeInteger(x)) continue;
		if (year === undefined || Math.abs(x - requested) < Math.abs(year - requested)) year = x;
		if (year === requested) break;
	}
	if (year === undefined) return;
	const values = rows.filter((row) => row.x === year).map((row) =>
		'median' in row ? { label: medianLabel, value: row.median } : { label: row.series, value: row.value }
	);
	return { year, requested, values };
}
