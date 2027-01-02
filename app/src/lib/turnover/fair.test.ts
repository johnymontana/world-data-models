import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { loadEngine, staticFetch } from '../fair-explorer/testing';
import type { FairEngine } from '../models/fair/engine';
import { describeFairRun } from '../session';
import { compareRuns, COMPARISON, cutsTooMuch, describeComparison, FOSSIL, scenarioFossil, turnoverEdit } from './fair';
import { NO_CHANGE, simulate, type Change, type Equipment } from './turnover';

vi.mock('$app/paths', () => ({ asset: (path: string) => path }));

const cars: Equipment = { meanLifetime: 21.8, spread: 5.3, stock: 1150, intensity: 2.26, growth: 1 };
const clean: Change = { clean: { by: 2035, shape: 's-curve' }, retireAt: null };
const members = { start: 0, count: 64 };

// These run 64 members. The slowest takes 3 to 6 s at a load average of 17 to 33 on 4 cores, and 5 to 22 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 593 to 837 ms at a one-minute load of 1.35 to 1.41.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
let engine: FairEngine;
beforeAll(async () => {
	vi.stubGlobal('fetch', staticFetch);
	engine = await loadEngine();
});
afterAll(() => vi.unstubAllGlobals());

const fossil = async (scenario: string) => scenarioFossil(await engine.emissions({ scenario, species: [FOSSIL] }));
const run = (scenario: string, edits?: ReturnType<typeof turnoverEdit>[]) => engine.run({ scenario, ...(edits ? { edits } : {}), members, ...COMPARISON });

test('without a change the edit is the scenario itself, and the difference is exactly zero for every member and year', async () => {
	for (const scenario of ['ssp119', 'ssp245', 'ssp585']) {
		const base = await fossil(scenario);
		const edit = turnoverEdit(base, simulate(cars, NO_CHANGE), simulate(cars));
		expect(edit).toMatchObject({ from: 2027, values: base });
		const { difference, period, zero } = compareRuns(await run(scenario, [edit]), await run(scenario));
		expect(difference.data.every((v) => v === 0)).toBe(true);
		expect(period).toEqual([0, 0, 0]);
		expect(zero).toBe(true);
	}
});

test('a change takes the avoided emissions, in Gt, from fossil CO2 and nothing else, and cools every member', async () => {
	const base = await fossil('ssp245');
	const [changed, unchanged] = [simulate(cars, clean), simulate(cars)];
	const edit = turnoverEdit(base, changed, unchanged);
	const table = await engine.emissions({ scenario: 'ssp245', edits: [edit], species: [FOSSIL, 'CO2 AFOLU'] });
	const plain = await engine.emissions({ scenario: 'ssp245', species: [FOSSIL, 'CO2 AFOLU'] });
	expect(table.series['CO2 AFOLU']).toEqual(plain.series['CO2 AFOLU']);
	plain.years.forEach((year, i) => {
		const less = plain.series[FOSSIL]![i]! - table.series[FOSSIL]![i]!;
		const k = year - 2026;
		if (k < 1 || year > 2100) expect(less).toBe(0);
		else expect(less).toBeCloseTo((unchanged.emissions[k]! - changed.emissions[k]!) / 1000, 10);
	});
	const comparison = compareRuns(await run('ssp245', [edit]), await run('ssp245'));
	expect(comparison.zero).toBe(false);
	expect(comparison.period[2]).toBeLessThan(0);
});

test('a cut beyond the scenario’s fossil CO2 is found', () => {
	// Every fossil unit goes in 2027: 2.6 Gt fits into 5 Gt, ten times as much does not.
	const scenario = Array<number>(74).fill(5);
	const cut = (stock: number) => {
		const fleet = { ...cars, stock, growth: 0 };
		return turnoverEdit(scenario, simulate(fleet, { clean: { by: 2027, shape: 'step' }, retireAt: 1 }), simulate(fleet));
	};
	expect(cutsTooMuch(scenario, cut(1150))).toBeNull();
	expect(cutsTooMuch(scenario, cut(11500))).toBe(2027);
});

test('the record holds the settings, the pack and the difference', async () => {
	const edit = turnoverEdit(await fossil('ssp245'), simulate(cars, clean), simulate(cars));
	const changed = await run('ssp245', [edit]);
	const comparison = compareRuns(changed, await run('ssp245'));
	const settings = { case: 'cars', equipment: cars, change: clean };
	const record = describeComparison(describeFairRun(changed), comparison, settings, { name: 'stock-turnover', sha256: 'abc' });
	expect(record.inputs).toMatchObject({ edits: [edit], turnover: settings });
	expect(record.packs.map((p) => p.name)).toEqual(['scenarios', 'stock-turnover']);
	expect(record.summary.find((s) => s.name === 'warming difference from the scenario 2081-2100 p50')).toEqual({ name: expect.any(String), value: comparison.period[1], unit: '°C' });
	expect(new Set(record.summary.map((s) => s.name)).size).toBe(record.summary.length);
});
