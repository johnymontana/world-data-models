import { describe, expect, it } from 'vitest';
import type { Dataset, DatasetInfo, Observation } from './pack';
import { parseCsv, parseObservations } from './pack';
import { align, changeSince, compareYears, lastComplete, latestDecade, latestYear, onSharedYears, periodMean, running, spread, toCsv, valueIn } from './series';

const row = (year: number, value: number, more: Partial<Observation> = {}): Observation => ({ year, value, lower: null, upper: null, complete: true, months: 12, ...more });
const dataset = (id: string, from: number, values: number[], more: Partial<DatasetInfo> = {}): Dataset => ({
	info: { id, title: id, unit: '°C', baseline: 'its own', version: '1', citation: 'A, B', licence: { spdx: 'CC-BY-4.0' }, ...more } as DatasetInfo,
	rows: values.map((v, i) => row(from + i, v))
});

describe('parsing', () => {
	it('reads the columns of the tidy files, empty cells as null', () => {
		const text = 'year,value,lower,upper,unit,baseline,status,months\n2025,1.07,1.03,1.11,°C,1961–1990 mean,complete,12\n2026,0.62,,,°C,1991–2020 mean,partial,\n2027,3.2,,,°C,none,complete,1\n';
		expect(parseObservations(text)).toEqual([
			{ year: 2025, value: 1.07, lower: 1.03, upper: 1.11, complete: true, months: 12 },
			{ year: 2026, value: 0.62, lower: null, upper: null, complete: false, months: null },
			{ year: 2027, value: 3.2, lower: null, upper: null, complete: true, months: 1 }
		]);
	});
	it('reads quoted cells', () => {
		expect(parseCsv('a,b,c\n"x, ""y""",,2\n')).toEqual([{ a: 'x, "y"', b: '', c: '2' }]);
	});
	it('refuses what it does not understand', () => {
		expect(() => parseObservations('year,value,status\n2025,abc,complete\n')).toThrow(/value is not a number/);
		expect(() => parseObservations('year,value,status\n2025,1,maybe\n')).toThrow(/unknown status/);
		expect(() => parseCsv('a,b\n1\n')).toThrow(/1 cells for 2/);
	});
});

describe('align', () => {
	// Baseline 2000–2001, overlap 2002–2003.
	const alignment = { baseline: { from: 2000, to: 2001 }, overlap: { from: 2002, to: 2003 } };
	const a = dataset('a', 2000, [1, 3, 5, 7]); // own baseline mean 2: becomes -1, 1, 3, 5; overlap mean 4
	const b = dataset('b', 2000, [10, 10, 11, 13]); // becomes 0, 0, 1, 3; overlap mean 2
	const late = dataset('late', 2002, [100, 102, 104]); // overlap mean 101, anchor 3: shifted by -98

	it('subtracts a dataset’s own mean when it covers the baseline', () => {
		const [x] = align([a, b], alignment);
		expect(x).toMatchObject({ method: 'direct', offset: -2 });
		expect(x!.rows.map((r) => r.value)).toEqual([-1, 1, 3, 5]);
	});
	it('shifts one that does not to the average of the others over the overlap', () => {
		const x = align([a, b, late], alignment)[2]!;
		expect(x).toMatchObject({ method: 'overlap', offset: -98 });
		expect(x.rows.map((r) => r.value)).toEqual([2, 4, 6]);
	});
	it('can shift to one named dataset', () => {
		const x = align([a, b, late], { ...alignment, anchor: 'b' })[2]!;
		expect(x.offset).toBe(-99);
	});
	it('keeps directly aligned datasets without substituting one for a missing anchor', () => {
		const named = { ...alignment, anchor: 'b' };
		expect(align([a, late], named)).toEqual(align([a], named));
		expect(align([late], named)).toEqual([]);
		// The anchor exists but lacks one overlap year. It can still be shown on its own baseline.
		const short = { ...b, rows: b.rows.slice(0, -1) };
		expect(align([a, short, late], named)).toEqual(align([a, short], named));
	});
	it('does not count a dataset that misses one baseline year, or has it in part, as covering it', () => {
		const partly = { ...a, rows: a.rows.map((r) => (r.year === 2001 ? { ...r, complete: false } : r)) };
		expect(align([partly, b], alignment)[0]!.method).toBe('overlap');
		expect(align([dataset('c', 2001, [0, 0, 0]), b], alignment)[0]!.method).toBe('overlap');
	});
	it('moves the published range along', () => {
		const ranged = { ...a, rows: a.rows.map((r) => ({ ...r, lower: r.value - 1, upper: r.value + 1 })) };
		expect(align([ranged], alignment)[0]!.rows[3]).toMatchObject({ value: 5, lower: 4, upper: 6 });
	});
	it('keeps changes within a dataset, whichever the method', () => {
		const x = align([a, b, late], alignment)[2]!;
		expect(changeSince(x, { from: 2002, to: 2003 }, 2004)).toBe(3);
	});
	it('omits only the series that cannot be put on the common baseline', () => {
		expect(align([late], alignment)).toEqual([]);
		expect(align([a, dataset('far', 2010, [1])], alignment)).toEqual(align([a], alignment));
	});
	it('leaves absolute values alone', () => {
		expect(align([a], null)[0]).toMatchObject({ method: 'published', offset: 0, rows: a.rows });
	});
});

describe('summaries', () => {
	const [a, b] = align([dataset('a', 2000, [1, 2, 3]), dataset('b', 2000, [3, 4])], null) as [ReturnType<typeof align>[0], ReturnType<typeof align>[0]];
	a.rows.push(row(2003, 9, { complete: false, months: 4 }));

	it('ignores the running year everywhere but in `running`', () => {
		expect(lastComplete(a).year).toBe(2002);
		expect(valueIn(a, 2003)).toBeNull();
		expect(running(a)?.months).toBe(4);
		expect(running(b)).toBeNull();
		expect(periodMean(a.rows, { from: 2002, to: 2003 })).toBeNull();
		expect(onSharedYears([a, b]).years).toEqual([2000, 2001, 2002]);
	});
	it('takes the newest year that two datasets share', () => {
		expect(latestYear([a, b])).toBe(2001);
		expect(latestYear([a])).toBe(2002);
		expect(latestDecade([a, b])).toEqual({ from: 1992, to: 2001 });
	});
	it('has no year, decade or spread for an empty headline', () => {
		expect(latestYear([])).toBeNull();
		expect(latestDecade([])).toBeNull();
		expect(spread([], (d) => valueIn(d, 2001))).toBeNull();
	});
	it('compares only complete years after calibration, including the edges of the model range', () => {
		const model = { years: [2000, 2001, 2002, 2003], p5: [2, 2, 1, 1], p95: [3, 4, 3, 4] };
		expect(compareYears([a], model, 2000)).toEqual({ compared: 2, outside: [] });
		expect(compareYears([], model, 2000)).toEqual({ compared: 0, outside: [] });
		expect(compareYears([a], { ...model, p5: [2, 2.01, 1, 1], p95: [3, 4, 2.99, 4] }, 2000))
			.toEqual({ compared: 2, outside: [2001, 2002] });
	});
	it('gives the mean, the range and who is in it', () => {
		expect(spread([a, b], (d) => valueIn(d, 2001))).toMatchObject({ mean: 3, low: 2, high: 4 });
		expect(spread([a, b], (d) => valueIn(d, 2002))?.datasets).toEqual([a]);
		expect(spread([a, b], (d) => valueIn(d, 1900))).toBeNull();
	});
	it('marks a missing year as NaN', () => {
		expect(onSharedYears([a, b]).values[1]).toEqual([3, 4, NaN]);
	});
	it('writes both the published and the common-baseline value', () => {
		const source = [{ url: 'https://example.org/one', sha256: 'a' }, { url: 'https://example.org/two', sha256: 'b' }];
		const [x] = align([dataset('a', 2000, [1, 3], { source })], { baseline: { from: 2000, to: 2001 }, overlap: { from: 2000, to: 2001 } });
		const rows = parseCsv(toCsv([x!], '2000–2001 mean'));
		expect(rows[1]).toMatchObject({ source: 'https://example.org/one https://example.org/two', licence_terms: 'CC BY 4.0' });
		expect(rows[1]).toMatchObject({ dataset: 'a', year: '2001', value: '1', published_value: '3', offset_added: '-2', baseline: '2000–2001 mean', published_baseline: 'its own', licence: 'CC-BY-4.0', citation: 'A, B' });
	});
});
