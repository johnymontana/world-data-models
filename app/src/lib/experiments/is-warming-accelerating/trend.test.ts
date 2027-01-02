import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseCsv, parseObservations } from '../../observations/pack';
import { fitTrends, type Estimate } from './trend';

// Half a unit in the last place of eight-decimal statsmodels output.
// Fixed in #26 before implementation, for fitted °C and rates in °C per decade.
export const REFERENCE_TOLERANCE = 5e-9;

// Half a unit in the last place of statsmodels summary2 at four decimals.
// Fixed in #26 for the change and its standard error, both in °C per decade.
export const SUMMARY_TOLERANCE = 5e-5;

// The series is exactly linear in binary. Allow only rounding from double
// arithmetic in the projection and sums over 56 observations, in °C per decade.
export const LINEAR_TOLERANCE = 1e-12;

type Printed = Record<keyof Estimate, string>;
type Line = { intercept: Printed; slope: Printed; fitted: string[] };
type Reference = {
	id: string;
	inputs_sha256: string;
	single: Line;
	splits: (Line & { year: number; change: Printed; after: Printed })[];
};

const read = (path: string) => readFileSync(join(import.meta.dirname, '../../../../..', path), 'utf8');

test('IGCC and HadCRUT5 match statsmodels for one line and three break years', () => {
	const golden: { years: number[]; series: Reference[] } = JSON.parse(read('validation/trends/expected.json'));
	// From the 2000 break summary2 tables recorded in #26.
	const summary = [
		{ id: 'temperature-igcc', value: 0.0723, se: 0.0377 },
		{ id: 'temperature-hadcrut5', value: 0.0638, se: 0.0378 }
	];
	expect(golden.series.map((s) => s.id)).toEqual(summary.map((s) => s.id));
	expect(golden.years).toEqual(Array.from({ length: 56 }, (_, i) => 1970 + i));
	for (const [i, reference] of golden.series.entries()) {
		const csv = read(`packs/observations/data/${reference.id}.csv`);
		const rows = parseObservations(csv).filter((r) => r.complete && r.year >= 1970 && r.year <= 2025);
		expect(rows.map((r) => r.year)).toEqual(golden.years);
		// Later observations and partial years are outside this comparison.
		const inputs = parseCsv(csv)
			.filter((r) => r.status === 'complete' && golden.years.includes(Number(r.year)))
			.map((r) => `${r.year},${r.value}\n`).join('');
		expect(createHash('sha256').update(inputs).digest('hex')).toBe(reference.inputs_sha256);
		expect(reference.splits.map((s) => s.year)).toEqual([1980, 2000, 2015]);
		for (const split of reference.splits) {
			const result = fitTrends(rows, split.year);
			const check = (value: number, printed: string) => {
				// tolerance trends/statsmodels: 5e-9
				expect(Math.abs(value - Number(printed)), `${reference.id} break ${split.year}, expected ${printed}`).toBeLessThanOrEqual(REFERENCE_TOLERANCE);
			};
			const compare = (estimate: Estimate, printed: Printed) => {
				for (const key of ['value', 'se', 'low', 'high'] as const) check(estimate[key], printed[key]);
			};
			for (const [line, expected] of [[result.single, reference.single], [result.split, split]] as const) {
				compare(line.intercept, expected.intercept);
				compare(line.slope, expected.slope);
				expect(line.fitted).toHaveLength(golden.years.length);
				expect(expected.fitted).toHaveLength(golden.years.length);
				line.fitted.forEach((v, j) => check(v, expected.fitted[j]!));
			}
			compare(result.before, split.slope);
			compare(result.after, split.after);
			compare(result.change, split.change);
			if (split.year === 2000) {
				for (const key of ['value', 'se'] as const) {
					// tolerance trends/statsmodels: 5e-5
					expect(Math.abs(result.change[key] - summary[i]![key])).toBeLessThanOrEqual(SUMMARY_TOLERANCE);
				}
			}
		}
	}
});

const linear = Array.from({ length: 56 }, (_, i) => ({ year: 1970 + i, value: 1 + i / 32 }));

test('an exactly linear series keeps the same slope at every break', () => {
	for (const { year } of linear.slice(1, -1)) {
		const { single, before, after, change } = fitTrends(linear, year);
		const slope = 10 / 32;
		for (const error of [change.value, single.slope.value - slope, before.value - slope, after.value - slope]) {
			// tolerance trends/linear: 1e-12
			expect(Math.abs(error)).toBeLessThanOrEqual(LINEAR_TOLERANCE);
		}
	}
});

test('rejects gaps, repeated or reversed years, partial years and non-finite data', () => {
	for (const rows of [
		linear.filter((r) => r.year !== 1995),
		[linear[0]!, ...linear],
		[...linear].reverse(),
		[...linear, { year: 2026, value: 1, complete: false }],
		[...linear, { year: 2026, value: NaN }],
		[...linear, { year: 2026, value: Infinity }]
	]) expect(() => fitTrends(rows, 2000)).toThrow(/consecutive/);
});

test('requires a whole interior break year and positive residual degrees of freedom', () => {
	expect(() => fitTrends(linear.slice(0, 3), 1971)).toThrow(/four/);
	for (const year of [1969, 1970, 1999.5, 2025, 2026, NaN]) {
		expect(() => fitTrends(linear, year)).toThrow(/break year/);
	}
});
