// Annual global CO₂ in GtCO₂ per year, including land use. The scenarios
// share the history of their calibration up to and including 2021.
import type { GlobalYear } from '../../budget/packs';
import type { EmissionsTable } from '../../models/fair';

export const FIRST = 2022;
export const LAST = 2100;
export const SCENARIOS = ['ssp119', 'ssp126', 'ssp245', 'ssp370', 'ssp434', 'ssp460', 'ssp534-over', 'ssp585'] as const;

function annual(x: number[], y: number[]) {
	if (!x.length || x.some((year, i) => year !== FIRST + i || !Number.isFinite(y[i]))) {
		throw new Error(`Expected one CO₂ total per year from ${FIRST}.`);
	}
	return { x, y };
}

/** Exclude projections even when they have estimates for both components. */
export function recordedCo2(history: GlobalYear[]) {
	const overlap = history.filter((row) => !row.projected && row.year >= FIRST && row.year <= LAST);
	return annual(overlap.map((row) => row.year), overlap.map((row) => row.total));
}

/** FaIR's emissions service returns CO2 FFI + CO2 AFOLU as CO2, by calendar year. */
export function scenarioCo2({ years, series }: EmissionsTable) {
	const from = years.indexOf(FIRST);
	const to = years.indexOf(LAST);
	if (from < 0 || to < 0 || !series.CO2) throw new Error(`Missing CO₂ for ${FIRST}–${LAST}.`);
	return annual(Array.from(years.subarray(from, to + 1)), Array.from(series.CO2.subarray(from, to + 1)));
}
