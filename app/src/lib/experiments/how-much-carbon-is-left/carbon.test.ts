import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { loadEngine, staticFetch } from '../../fair-explorer/testing';
import { valueAt } from '../../models/fair/read';
import type { EmissionsEdit } from '../../models/fair';
import type { FairEngine } from '../../models/fair/engine';
import { AFOLU, budgetBars, co2Edits, cumulativeCo2, emittedAt, FFI, FIRST_OWN_YEAR, SCENARIOS, straightness } from './carbon';

// Some of these run the model. The slowest takes 1.5 to 2.1 s at a load average of 17 to 33 on 4 cores, and 4 to 16 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 193 to 333 ms at a one-minute load of 1.27 to 1.33.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** Warming at year starts from 1850, flat until 2020. */
const path = (emittedSince: number[], warmingSince: number[]) => ({
	emitted: Float64Array.from([...Array<number>(170).fill(2000), ...emittedSince.map((v) => 2000 + v)]),
	warming: Float64Array.from([...Array<number>(170).fill(1), ...warmingSince.map((v) => 1 + v)])
});

test('a straight path has the slope of its ends and no bend', () => {
	expect(straightness(path([0, 100, 200], [0, 0.05, 0.1]))).toEqual({ until: 2022, emitted: 200, slope: expect.closeTo(0.5, 10), bend: expect.closeTo(0, 10), bendYear: expect.any(Number) });
});

test('the line ends where cumulative CO2 is highest, and a bend keeps its sign', () => {
	const line = straightness(path([0, 100, 200, 150], [0, 0.08, 0.1, 0.3]));
	expect(line).toMatchObject({ until: 2022, bendYear: 2021 });
	expect(line.bend).toBeCloseTo(0.03, 10);
	expect(() => straightness(path([0, -1], [0, 0]))).toThrow('adds no CO2');
});

test('a limit is reached between two year starts, or not at all', () => {
	expect(emittedAt(path([0, 100, 200], [0, 0.2, 0.6]), 1.4)).toEqual({ year: 2021, co2: expect.closeTo(150, 8) });
	expect(emittedAt(path([0, 100], [0, 0.2]), 2)).toBeNull();
});

test('budgets are placed by what was emitted before they start', () => {
	const budgets = { '1.5': [900, 650, 500, 400, 300], '1.7': [1450, 1050, 850, 700, 550], '2.0': [2300, 1700, 1350, 1150, 900] };
	const bars = budgetBars({ id: '', label: '', from: 2020, table: '', likelihoods: [17, 33, 50, 67, 83], budgets }, 2400);
	expect(bars[0]).toEqual({ limit: '1.5', safe: 2700, even: 2900, risky: 3300 });
});

describe('with the real model', () => {
	let engine: FairEngine;
	beforeAll(async () => {
		vi.stubGlobal('fetch', staticFetch);
		engine = await loadEngine();
	});
	afterAll(() => vi.unstubAllGlobals());

	test('the scenarios share their CO2 until 2021, and cumulative CO2 counts to the start of the year', async () => {
		const tables = await Promise.all(SCENARIOS.map((scenario) => engine.emissions({ scenario, species: [FFI, AFOLU] })));
		const at2022 = tables.map((t) => cumulativeCo2(t)[FIRST_OWN_YEAR - 1850]!);
		expect(new Set(at2022).size).toBe(1);
		const [t] = tables;
		expect(cumulativeCo2(t!)[0]).toBe(0);
		expect(cumulativeCo2(t!)[1]).toBe(t!.series[FFI]![100]! + t!.series[AFOLU]![100]!);
	});

	test('giving a scenario its own CO2 changes nothing; giving it another’s changes only the future', async () => {
		const own = await engine.emissions({ scenario: 'ssp245', species: [FFI, AFOLU] });
		const other = await engine.emissions({ scenario: 'ssp126', species: [FFI, AFOLU] });
		// A tenth of the ensemble is enough here; the browser check uses all of it.
		const run = (edits: EmissionsEdit[]) => engine.run({ scenario: 'ssp245', edits, members: { start: 0, count: 84 } });
		const [plain, same, swapped] = [await run([]), await run(co2Edits(own)), await run(co2Edits(other))];
		expect(valueAt(same, 'warming', 2100)).toBe(valueAt(plain, 'warming', 2100));
		expect(valueAt(swapped, 'warming', 2022)).toBe(valueAt(plain, 'warming', 2022));
		expect(valueAt(swapped, 'warming', 2100)).toBeLessThan(valueAt(plain, 'warming', 2100));
	});
});
