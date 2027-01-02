import { expect, test } from 'vitest';
import type { Dataset, DatasetInfo } from '../observations/pack';
import { selected, summary } from './summary';

function dataset(id: string, indicator: string, start: number, values: number[]): Dataset {
	return {
		info: { id, indicator } as DatasetInfo,
		rows: values.map((value, i) => ({ year: start + i, complete: true, value, months: 12, lower: null, upper: null }))
	};
}

test('the temperature anchor aligns a short record but stays out of the range', () => {
	const temperature = selected.find((i) => i.id === 'temperature')!;
	const indicator = {
		...temperature, alignment: { baseline: { from: 2000, to: 2001 }, overlap: { from: 2002, to: 2003 }, anchor: 'temperature-igcc' }
	};
	const anchor = dataset('temperature-igcc', 'temperature', 2000, [10, 10, 11, 13, 17]);
	const first = dataset('temperature-hadcrut5', 'temperature', 2000, [1, 3, 5, 7, 8, 12]);
	const short = dataset('temperature-jma', 'temperature', 2002, [100, 102, 104]);
	// Subtract 2 from the full record and shift the short record by 2 - 101.
	expect(summary(indicator, [first, anchor, short])).toMatchObject({
		year: 2004, anchor: { info: anchor.info }, latest: { low: 5, mean: 5.5, high: 6 }
	});
});

test('a missing global series leaves no headline and the partial year stays out', () => {
	const co2 = selected.find((i) => i.id === 'co2')!;
	const global = dataset('co2-noaa-global', 'co2', 2024, [10, 20]);
	global.rows[1]!.complete = false;
	const station = dataset('co2-noaa-mauna-loa', 'co2', 2024, [15, 25]);
	expect(summary(co2, [station])).toBeNull();
	expect(summary(co2, [station, global])).toMatchObject({ year: 2024, latest: { mean: 10, datasets: [expect.anything()] } });
});
