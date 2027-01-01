import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { loadEngine, staticFetch } from '../../fair-explorer/testing';
import type { FairEngine } from '../../models/fair/engine';
import type { EmissionsTable, FairRun } from '../../models/fair';
import { CO2, difference, noMoreCo2, overtakes, peak, sulphur, SULPHUR, sulphurEdits } from './aerosols';

// Some of these run the model. The slowest takes 1.4 to 1.7 s at a load average of 17 to 33 on 4 cores, and 4 to 13 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 233 to 258 ms at a one-minute load of 1.33 to 1.50.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const YEARS = [2025, 2026, 2027, 2028, 2029];
const table = { years: Float64Array.from(YEARS), series: { [SULPHUR]: Float64Array.from([10, 10, 10, 10, 20]) } } as EmissionsTable;

test('a cut is phased in from 2026 and then follows the scenario, scaled', () => {
	expect([...sulphur(table, { factor: 0.2, by: 2028 })].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([10, 10, 6, 2, 4]);
	expect([...sulphur(table, { factor: 1, by: 2028 })]).toEqual([10, 10, 10, 10, 20]);
});

test('one line overtakes another when it is above it for good', () => {
	expect(overtakes(YEARS, [1, 0, 1, 1, 1], [0, 0, 0, 0, 0], 2029)).toBe(2027);
	expect(overtakes(YEARS, [1, 1, 1, 1, 0], [0, 0, 0, 0, 0], 2029)).toBeNull();
	expect(overtakes(YEARS, [1, 1, 1, 1, 0], [0, 0, 0, 0, 0], 2028)).toBe(2025);
	expect(peak(YEARS, [0, 3, 1, 2, 9], 2028)).toEqual({ year: 2026, value: 3 });
});

test('differences are taken member by member', () => {
	const run = (members: number[]) => ({ years: Float64Array.from([0]), series: { warming: { members: Float64Array.from(members) } } }) as unknown as FairRun;
	// The medians are 2 and 2, but the median member gains 1.
	expect(difference(run([2, 4, 1]), run([1, 2, 3])).median[0]).toBe(1);
});

describe('with the real model', () => {
	let engine: FairEngine;
	let own: EmissionsTable;
	let base: FairRun;
	/** A tenth of the ensemble is enough here; the browser check uses all of it. */
	const some = { memberSeries: ['warming' as const], members: { start: 0, count: 84 } };
	beforeAll(async () => {
		vi.stubGlobal('fetch', staticFetch);
		engine = await loadEngine();
		own = await engine.emissions({ scenario: 'ssp245', species: [SULPHUR, ...CO2] });
		base = await engine.run({ scenario: 'ssp245', ...some });
	});
	afterAll(() => vi.unstubAllGlobals());

	test('factor 1 is exactly the scenario, in every year and every member', async () => {
		const edits = sulphurEdits(own, { factor: 1, by: 2030 });
		expect(edits).toHaveLength(1);
		const same = difference(await engine.run({ scenario: 'ssp245', edits, ...some }), base);
		for (const band of [same.low, same.median, same.high]) expect(band.every((v) => v === 0)).toBe(true);
	});

	test('less sulphur warms, sooner when it is cut sooner; less CO2 cools', async () => {
		const run = async (edits: ReturnType<typeof sulphurEdits>) => difference(await engine.run({ scenario: 'ssp245', edits, ...some }), base);
		const [fast, slow, co2] = [await run(sulphurEdits(own, { factor: 0.2, by: 2030 })), await run(sulphurEdits(own, { factor: 0.2, by: 2060 })), await run(noMoreCo2(own))];
		const at = (year: number) => year - 1750;
		expect(fast.median.subarray(0, at(2027) + 1).every((v) => v === 0)).toBe(true);
		expect(fast.median[at(2035)]!).toBeGreaterThan(slow.median[at(2035)]!);
		expect(slow.median[at(2035)]!).toBeGreaterThan(0);
		expect(co2.median[at(2100)]!).toBeLessThan(-slow.median[at(2100)]!);
	});
});
