import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { periodMeans } from '../models/percentiles';
import { correlation, crossings, memberDifference, midpoint, periodPercentiles, runningMeans, subset, type MemberSeries } from './statistics';
import { loadEngine, staticFetch } from './testing';

beforeAll(() => vi.stubGlobal('fetch', staticFetch));
afterAll(() => vi.unstubAllGlobals());

const series = (members: number, f: (m: number, year: number) => number): MemberSeries => ({
	data: Float64Array.from({ length: members * 551 }, (_, i) => f(Math.floor(i / 551), 1750 + (i % 551))),
	members,
	steps: 551,
	startYear: 1750
});

test('a running mean equals the period mean of the same years', () => {
	const s = series(3, (m, y) => Math.sin(y / 7) + m);
	const means = runningMeans(s, 1990, 2200);
	for (const start of [1990, 2021, 2081, 2200]) {
		const want = periodMeans(s.data, 3, 551, 1750, start, start + 19);
		for (let m = 0; m < 3; m += 1) expect(means[m * 211 + start - 1990]).toBeCloseTo(want[m]!, 11);
	}
	expect(() => runningMeans(s, 1990, 2290)).toThrow(/outside/);
});

test('a level is crossed in the first 20-year period whose mean exceeds it', () => {
	// 0.02 °C a year from 2000: the mean over y..y+19 is 0.02·(y + 10 − 2000).
	const [c] = crossings(series(1, (_, y) => 0.02 * Math.max(0, y - 2000)), [0.99], 2100);
	expect(c).toMatchObject({ median: 2040, earliest: 2040, latest: 2040, share: 1 });
	expect(midpoint(2040)).toBe(2050);
	// Out of reach, and out of the horizon.
	expect(crossings(series(1, (_, y) => 0.02 * Math.max(0, y - 2000)), [2.5], 2100)[0]!.median).toBeNull();
	expect(crossings(series(1, (_, y) => 0.02 * Math.max(0, y - 2000)), [2.5], 2299)[0]!.median).toBe(2116);
});

test('one hot year does not cross a level; the faster half of the members crosses first', () => {
	expect(crossings(series(1, (_, y) => (y === 2030 ? 5 : 0)), [1], 2100)[0]!).toMatchObject({ median: null, share: 0 });
	const [c] = crossings(series(101, (m, y) => (m / 100) * 0.04 * Math.max(0, y - 2000)), [1.5], 2100);
	expect(c!.earliest!).toBeLessThan(c!.median!);
	expect(c!.latest).toBeNull();
	// The last period, 2081–2100, has mean 3.6·m/100: members above 41.67 cross.
	expect(c!.share).toBeCloseTo(59 / 101, 12);
});

test('differences are taken within members, not between percentiles', () => {
	// The same spread in both, and every member exactly 1 lower.
	const a = series(101, (m) => m / 10);
	const b = series(101, (m) => m / 10 + 1);
	expect(periodPercentiles(memberDifference(a, b), 2081, 2100, [5, 50, 95]).map((v) => Number(v.toFixed(9)))).toEqual([-1, -1, -1]);
	// Reversed order of members: the ends of the ranges are equal, the members are not.
	const reversed = series(101, (m) => (100 - m) / 10);
	expect(periodPercentiles(memberDifference(a, reversed), 2081, 2100, [5, 95]).map((v) => Number(v.toFixed(9)))).toEqual([-9, 9]);
	expect(() => memberDifference(a, series(100, () => 0))).toThrow(/same members/);
});

test('a subset keeps the members asked for, in order', () => {
	const s = subset(series(5, (m) => m), [1, 4]);
	expect(s.members).toBe(2);
	expect([s.data[0], s.data[551]]).toEqual([1, 4]);
});

test('correlation', () => {
	expect(correlation([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 12);
	expect(correlation([1, 2, 3], [3, 1, 2])).toBeCloseTo(-0.5, 12);
});

test('on the real ensemble, crossing years agree with a search written out by hand', async () => {
	const engine = await loadEngine();
	const run = await engine.run({ scenario: 'ssp585', memberSeries: ['warming'] });
	const data = run.series.warming!.members!;
	const [c] = crossings({ data, members: 841, steps: 551, startYear: 1750 }, [2], 2100);
	let want = 0;
	for (let start = 1990; want === 0; start += 1) {
		const means = Array.from({ length: 841 }, (_, m) => {
			let sum = 0;
			for (let y = start; y < start + 20; y += 1) sum += (data[m * 551 + y - 1750]! + data[m * 551 + y - 1749]!) / 2;
			return sum / 20;
		}).sort((a, b) => a - b);
		if (means[420]! > 2) want = start;
	}
	expect(c!.median).toBe(want);
	expect(c!.earliest!).toBeLessThan(want);
	expect(c!.latest!).toBeGreaterThan(want);
}, 180_000); // The real ensemble: 0.6 s on an idle machine of 4 cores, 14 to 47 s at a load average of 27 to 55.
