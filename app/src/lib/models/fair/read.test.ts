import { expect, test } from 'vitest';
import { valueAt } from './read';
import type { FairRun } from './types';

// 0.1 and 0.3 have no exact binary form: interpolation that touched a whole year would show.
const values = [0.1, 0.3, -2, 7.7];
const run = {
	years: Float64Array.from([1750, 1751, 1752, 1753]),
	series: { warming: { id: 'warming', unit: '°C', percentiles: [50, 95], bands: [Float64Array.from(values), Float64Array.from(values, (v) => v + 1)], periods: [] } }
} as unknown as FairRun;

test('a whole year gives the stored value, bit for bit', () => {
	values.forEach((v, i) => expect(valueAt(run, 'warming', 1750 + i)).toBe(v));
	expect(valueAt(run, 'warming', 1751, 95)).toBe(1.3);
});

test('a time within a year lies on the line between the two year starts', () => {
	for (let i = 0; i + 1 < values.length; i += 1) expect(valueAt(run, 'warming', 1750.5 + i)).toBe((values[i]! + values[i + 1]!) / 2);
	expect(valueAt(run, 'warming', 1752.25)).toBeCloseTo(-2 + 9.7 / 4, 12);
});

test('there is no value before the first year or after the last', () => {
	for (const year of [1749, 1749.5, 1753.5, 1754, NaN]) expect(valueAt(run, 'warming', year)).toBeNaN();
});

test('a percentile or an output that the run lacks is an error', () => {
	expect(() => valueAt(run, 'warming', 1751.5, 17)).toThrow('no 17th percentile');
	expect(() => valueAt(run, 'forcing', 1751.5)).toThrow('add it to');
});
