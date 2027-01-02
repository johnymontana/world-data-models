import { expect, test } from 'vitest';
import { overshoot } from './overshoot';

// Four calendar years. The run has an extra bound at either end. The
// emissions series starts later, with a short dip, and rises again in 2026.
const years = Float64Array.of(2021, 2022, 2023, 2024, 2025, 2026, 2027);
const analyse = (rows: number[][], co2 = [-1, 1, 0, -1, 5]) =>
	overshoot(
		years,
		Float64Array.from(rows.flatMap((row) => [100, ...row, 100])),
		{ years: years.slice(1, 6), series: { CO2: Float64Array.from(co2) } },
		{ from: 2022, to: 2025 }
	);

test('inside a complete-looking window, a repeated year cannot stand in for a missing one', () => {
	const good = Float64Array.of(2022, 2023, 2024, 2025);
	const gap = Float64Array.of(2022, 2024, 2024, 2025);
	for (const [bounds, years] of [[good, gap], [gap, good]] as const) {
		const table = { years, series: { CO2: Float64Array.of(2, 1, 0, -1) } };
		expect(() => overshoot(bounds, new Float64Array(4), table, { from: 2022, to: 2024 })).toThrow('consecutive');
	}
});

test('only the sustained crossing counts, and the last year includes its end', () => {
	const result = analyse([[3, 1, 2, 3, 1]]);
	expect([...result.years]).toEqual([2022, 2023, 2024, 2025]);
	expect([...result.emissions]).toEqual([-1, 1, 0, -1]);
	expect(result.zero).toBe(2024);
	expect([...result.warming]).toEqual([2, 1.5, 2.5, 2]);
	expect(result.peak).toEqual([2.5, 2.5, 2.5]);
	expect(result.change).toEqual([-0.5, -0.5, -0.5]);
	// Spells on either side of an exact tie count. The tie itself does not.
	expect(result.above.get('1.5')).toEqual([3, 3, 3]);
	expect(result.above.get('2.0')).toEqual([1, 1, 1]);
});

test('peak, duration and change of the median line all differ from the medians of those measures', () => {
	const result = analyse([
		[3, 1, 2, 3, 1], // annual means 2, 1.5, 2.5, 2
		[1, 1, 1, 1, 5], // 1, 1, 1, 3
		[1, 6, -4, 4, -4] // 3.5, 1, 0, 0
	]);
	expect([...result.warming]).toEqual([2, 1, 1, 2]);
	expect(result.peak).toEqual([expect.closeTo(2.55, 14), 3, expect.closeTo(3.45, 14)]);
	expect(result.above.get('1.5')).toEqual([1, 1, expect.closeTo(2.8, 14)]);
	expect(result.change).toEqual([expect.closeTo(-0.45, 14), 0, expect.closeTo(1.8, 14)]);
	expect(result.summary.find((s) => s.name === 'annual warming above 1.5 °C 2022-2025 p50')?.value).toBe(1);
	expect(result.summary.find((s) => s.name === 'warming change 2024-2025 p50')?.value).toBe(0);
});

test('a crossing in the last year gives a zero change, but a temporary dip alone cannot give a change', () => {
	const rows = [[0, 1, 2, 3, 4]];
	expect(analyse(rows, [1, 0, 1, -1]).change).toEqual([0, 0, 0]);
	expect(() => analyse(rows, [1, 0, -1, 1])).toThrow('sustained net zero');
	expect(() => analyse(rows, [1, 0, NaN, -1])).toThrow('missing CO₂');
	expect(() => analyse([[0, 1, NaN, 3, 4]])).toThrow('missing warming');
});
