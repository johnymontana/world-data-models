import { expect, test } from 'vitest';
import { percentileBands, percentilesOf, periodMeans } from './percentiles';

test('matches values computed with numpy.percentile', () => {
	// np.percentile([3, 1, 4, 1, 5, 9, 2, 6], [5, 17, 50, 83, 95])
	const want = [1, 1.19, 3.5, 5.81, 7.95];
	percentilesOf(new Float64Array([3, 1, 4, 1, 5, 9, 2, 6]), [5, 17, 50, 83, 95]).forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 12));
});

test('agrees with a definition-based reference on a seeded ensemble', () => {
	// The reference counts ranks instead of sorting: a different algorithm for the same definition.
	const members = 841;
	const steps = 7;
	let seed = 42;
	const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
	const data = Float64Array.from({ length: members * steps }, () => Math.log(random()) * 3 - 1);
	const orderStatistic = (values: number[], rank: number) =>
		values.find((v) => values.filter((w) => w < v).length <= rank && values.filter((w) => w <= v).length > rank)!;
	const percentiles = [0, 5, 17, 50, 83, 95, 100];
	const bands = percentileBands(data, members, steps, percentiles);
	for (let t = 0; t < steps; t += 1) {
		const column = Array.from({ length: members }, (_, m) => data[m * steps + t]!);
		percentiles.forEach((p, k) => {
			const h = ((members - 1) * p) / 100;
			const low = orderStatistic(column, Math.floor(h));
			const high = orderStatistic(column, Math.ceil(h));
			expect(bands[k]![t]).toBeCloseTo(low * (1 - (h % 1)) + high * (h % 1), 12);
		});
	}
	// Counting ranks is quadratic in the members: 0.5 s on an idle machine of 4 cores, 1.5 s at a load average of 35,
	// and on busier machines more than the default limit of 5 s.
}, 30_000);

test('one member is its own every percentile; NaN is not hidden', () => {
	expect(percentileBands(new Float64Array([1, 2]), 1, 2, [5, 95]).map((b) => [...b])).toEqual([[1, 2], [1, 2]]);
	expect(percentilesOf(new Float64Array([1, NaN, 2]), [50])[0]).toBeNaN();
	expect(() => percentileBands(new Float64Array(3), 2, 2, [50])).toThrow('expected 2 × 2');
});

test('a period mean averages years, not samples', () => {
	// Two members sampled at the start of 2000..2003: the years 2000 and 2001 average to …
	const data = new Float64Array([0, 1, 2, 3, 0, 0, 10, 99]);
	expect([...periodMeans(data, 2, 4, 2000, 2000, 2001)]).toEqual([1, 2.5]);
	expect(() => periodMeans(data, 2, 4, 2000, 2000, 2003)).toThrow('outside 2000–2002');
	// Half a year on would read between the samples.
	expect(() => periodMeans(data, 2, 4, 2000, 2000.5, 2001.5)).toThrow('whole years');
});
