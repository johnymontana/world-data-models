import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseAnswer, type ClimateModelId, type DailyRequest } from '../live/open-meteo';
import { periodMean, spread, yearlyDegreeDays } from './degree-days';

const REFERENCE = join(process.cwd(), '../validation/degree-days');
const read = (path: string) => readFileSync(join(REFERENCE, path), 'utf8');

/** Absolute, in °C days. Set before the first comparison: rounding in sums of 366 doubles, nothing else. */
const TOLERANCE = 1e-8;

interface Golden {
	library: string;
	version: string;
	runs: { input: string; column: string; base: number; years: number[]; hdd: (number | null)[]; cdd: (number | null)[] }[];
}
const golden = JSON.parse(read('golden/xclim.json')) as Golden;
const INPUTS: Record<string, Pick<DailyRequest, 'models' | 'from' | 'to'>> = {
	'recorded/london-2040.json': { models: ['MRI_AGCM3_2_S'], from: '2040-01-01', to: '2040-12-31' },
	'made/four-years.json': { models: ['MRI_AGCM3_2_S', 'CMCC_CM2_VHR4'], from: '2039-01-01', to: '2042-12-31' }
};
/** The daily series of a golden run, through the app's own reader. */
function daily(input: string, column: string) {
	const series = parseAnswer(read(input), { latitude: 0, longitude: 0, variable: 'temperature_2m_mean', ...INPUTS[input]! }, new Date(0));
	const id = (column.replace(/^temperature_2m_mean_?/, '') || series.models[0]!.id) as ClimateModelId;
	return { time: series.time, values: series.models.find((m) => m.id === id)!.values };
}
const days = (from: string, count: number) => Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10));

describe(`against ${golden.library} ${golden.version}`, () => {
	test('the reference is the version this was written for, with every base and series', () => {
		expect([golden.library, golden.version]).toEqual(['xclim', '1.0.2']);
		expect(golden.runs).toHaveLength(15);
	});

	test.each(golden.runs.map((run) => [`${run.input} ${run.column}, base ${run.base}`, run] as const))('agrees with xclim to 1e-8 °C days: %s', (_, run) => {
		const { time, values } = daily(run.input, run.column);
		const mine = yearlyDegreeDays(time, values, run.base);
		expect(mine.years).toEqual(run.years);
		for (const [kind, reference] of [['heating', run.hdd], ['cooling', run.cdd]] as const) {
			reference.forEach((want, i) => {
				const got = mine[kind][i]!;
				if (want === null) expect(got).toBeNaN();
				// tolerance degree-days/xclim: 1e-8
				else expect(Math.abs(got - want), `${kind} ${run.years[i]}: ${got}, xclim ${want}`).toBeLessThanOrEqual(TOLERANCE);
			});
		}
		// tolerance degree-days/xclim: 0
		expect(mine.incomplete.map((g) => g.year)).toEqual(run.years.filter((_, i) => run.hdd[i] === null));
	});
});

describe('yearlyDegreeDays', () => {
	test.each([[2041, 365], [2040, 366]])('a constant %i at the base gives 0 and 0, one degree above it the %i days', (year, count) => {
		const time = days(`${year}-01-01`, count);
		for (const base of [0, 15.5, 18]) {
			const at = yearlyDegreeDays(time, time.map(() => base), base);
			// tolerance degree-days/constant-series: 0
			expect([at.heating[0], at.cooling[0]]).toEqual([0, 0]);
			const above = yearlyDegreeDays(time, time.map(() => base + 1), base);
			// tolerance degree-days/constant-series: 0
			expect([above.heating[0], above.cooling[0]]).toEqual([0, count]);
			const below = yearlyDegreeDays(time, time.map(() => base - 1), base);
			// tolerance degree-days/constant-series: 0
			expect([below.heating[0], below.cooling[0]]).toEqual([count, 0]);
		}
	});

	test('a year is left out for a missing value and for days that are not there at all', () => {
		const time = days('2041-01-01', 365 + 365 + 10);
		const values = time.map((_, i) => (i === 3 ? NaN : 20));
		const yearly = yearlyDegreeDays(time, values, 18);
		expect(yearly.years).toEqual([2041, 2042, 2043]);
		// tolerance degree-days/constant-series: 0
		expect(Array.from(yearly.cooling)).toEqual([NaN, 730, NaN]);
		// tolerance degree-days/constant-series: 0
		expect(Array.from(yearly.heating)).toEqual([NaN, 0, NaN]);
		expect(yearly.incomplete).toEqual([{ year: 2041, missingDays: 1 }, { year: 2043, missingDays: 355 }]);
	});

	test('refuses arrays that do not belong together, and a base that is no number', () => {
		expect(() => yearlyDegreeDays(['2040-01-01'], [], 18)).toThrow('0 temperatures for 1 days');
		expect(() => yearlyDegreeDays(['2040-01-01'], [1], NaN)).toThrow('base');
	});
});

test('a period has a mean only if every year of it has a value', () => {
	const years = [2000, 2001, 2002, 2003];
	// tolerance degree-days/mean-and-spread: 0
	expect(periodMean(years, [1, 2, 6, NaN], [2000, 2002])).toBe(3);
	expect(periodMean(years, [1, 2, 6, NaN], [2001, 2003])).toBeNaN();
	expect(periodMean(years, [1, 2, 6, 7], [1999, 2001])).toBeNaN();
});

test('the spread counts each model once and leaves out those without a value', () => {
	// tolerance degree-days/mean-and-spread: 0
	expect(spread([4, 1, NaN, 10])).toEqual({ lowest: 1, median: 4, highest: 10 });
	// tolerance degree-days/mean-and-spread: 0
	expect(spread([4, 1, 2, 10])).toEqual({ lowest: 1, median: 3, highest: 10 });
	expect(spread([4, NaN])).toBeNull();
});
