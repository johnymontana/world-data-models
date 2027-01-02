import { expect, test } from 'vitest';
import { describePlume, fixed, plumeReadouts, plumeRows, plumeTable, referencePoints, seriesRows, seriesTable } from './data';
import { seriesColour } from './palette';

const x = [2000, 2001, 2002];
const band = { label: '5–95%', low: new Float64Array([0, 1, 2]), high: new Float64Array([2, 3, 4]) };

test('plume rows keep to the domain, ends included', () => {
	const rows = plumeRows(x, [1, 2, 3], [band], [2001, 2002]);
	expect(rows).toEqual([
		{ x: 2001, median: 2, bands: [{ low: 1, high: 3 }] },
		{ x: 2002, median: 3, bands: [{ low: 2, high: 4 }] }
	]);
	expect(plumeTable(rows, [band], [], 'Year', 'Median', fixed(1))).toEqual({
		columns: ['Year', 'Median', '5–95%'],
		rows: [[2001, '2.0', '1.0 to 3.0'], [2002, '3.0', '2.0 to 4.0']]
	});
	expect(describePlume(rows, [band], [], '°C', fixed(1))).toBe('The median goes from 2.0 °C in 2001 to 3.0 °C in 2002, 5–95% range 2.0 to 4.0 °C.');
	expect(describePlume([], [], [], '°C', fixed(1))).toBe('No data.');
});

test('reference series, on their own x, are in the table and the description', () => {
	const rows = plumeRows(x, [1, 2, 3], [band], [2001, 2002]);
	const references = referencePoints(
		[
			{ label: 'Observed', x: [2000, 2001, 2001.5], y: [9, 1.5, -0.5] },
			{ label: 'Gappy', x: [2001, 2002], y: [NaN, 4] }
		],
		[2001, 2002]
	);
	expect(plumeTable(rows, [band], references, 'Year', 'Median', fixed(1))).toEqual({
		columns: ['Year', 'Median', '5–95%', 'Observed', 'Gappy'],
		rows: [
			[2001, '2.0', '1.0 to 3.0', '1.5', '–'],
			[2001.5, '–', '–', '−0.5', '–'],
			[2002, '3.0', '2.0 to 4.0', '–', '4.0']
		]
	});
	expect(describePlume(rows, [], references, '°C', fixed(1))).toBe(
		'The median goes from 2.0 °C in 2001 to 3.0 °C in 2002. For comparison, Observed: 1.5 °C in 2001 to −0.5 °C in 2001.5. For comparison, Gappy: 4.0 °C in 2002 to 4.0 °C in 2002.'
	);
});

test('the readout and the table refuse a repeated x within a reference series', () => {
	const references = referencePoints([{ label: 'Observed', x: [1, 1, 2], y: [10, 20, 30] }]);
	expect(() => plumeReadouts([], references)).toThrow('Observed repeats x = 1');
	expect(() => plumeTable([], [], references, 'Year', 'Median', fixed(1))).toThrow('Observed repeats x = 1');
});

test('misaligned arrays are refused', () => {
	expect(() => plumeRows(x, [1, 2], [])).toThrow('the median has 2 values for 3');
	expect(() => plumeRows(x, [1, 2, 3], [{ ...band, high: [1] }])).toThrow('5–95% (high)');
	expect(() => referencePoints([{ label: 'Observed', x, y: [1] }])).toThrow('Observed has 1 values for 3');
	expect(() => seriesRows(x, [{ label: 'a', values: [1] }])).toThrow('a has 1 values for 3');
});

test('two bands are kept and a third is refused, by name', () => {
	const named = (label: string) => ({ ...band, label });
	const two = [named('5–95%'), named('17–83%')];
	expect(plumeTable(plumeRows(x, [1, 2, 3], two), two, [], 'Year', 'Median', fixed(1)).columns).toEqual(['Year', 'Median', '5–95%', '17–83%']);
	expect(() => plumeRows(x, [1, 2, 3], [...two, named('33–67%')])).toThrow('at most 2 bands, not 3: 5–95%, 17–83%, 33–67%');
});

test('series rows and their table', () => {
	const series = [{ label: 'CO2', values: [1, 2] }, { label: 'Aerosols', values: [-1, NaN] }];
	const rows = seriesRows(['a', 'b'], series);
	expect(rows.map((r) => r.value)).toEqual([1, 2, -1, NaN]);
	expect(seriesTable(rows, series, 'Case', fixed(1)).rows).toEqual([['a', '1.0', '−1.0'], ['b', '2.0', '–']]);
});

test('numbers never read "−0.0", and there is no ninth colour', () => {
	expect([fixed(1)(-0.04), fixed(0)(-0.4), fixed(1)(-0.06), fixed(2)(1.005e3)]).toEqual(['0.0', '0', '−0.1', '1005.00']);
	expect(seriesColour(8)).toBe('var(--series-8)');
	expect(() => seriesColour(9)).toThrow('Other');
});
