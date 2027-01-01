import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { instantiate, TWO_LAYER_DEFAULTS } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { loadEngine, staticFetch } from '../../fair-explorer/testing';
import { bandAt } from '../../models/fair/read';
import { loadObservations } from '../../observations/pack';
import { AEROSOL, annualMeans, decadesTo, DOUBLING, errorOf, judge, readRecord, SENSITIVITY, stops, warmingOf, type ObservedRecord, type Responses } from './fit';

// Opening the record and running the whole ensemble, before the tests, is the slow part: as in models/fair/engine.test.ts.
vi.setConfig({ hookTimeout: 210_000 });

const AEROSOLS = 'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions' as const;

test('the sliders stop at round numbers', () => {
	expect(stops(SENSITIVITY)).toHaveLength(19);
	expect(stops(AEROSOL)).toHaveLength(21);
	expect(stops(AEROSOL)[3]).toBe(0.3);
	expect(stops(SENSITIVITY).at(-1)).toBe(6);
});

test('decades end in the last complete year and never start before 1850', () => {
	const decades = decadesTo(2025);
	expect([decades[0], decades.at(-1), decades.length]).toEqual([{ from: 2016, to: 2025 }, { from: 1856, to: 1865 }, 17]);
	expect(decadesTo(2029).at(-1)).toEqual({ from: 1850, to: 1859 });
});

test('the error is the root mean square over the decades', () => {
	const warming = Float64Array.from({ length: 20 }, (_, i) => (i < 10 ? 1 : 2));
	const decades = [{ years: { from: 1860, to: 1869 }, value: 2.3 }, { years: { from: 1850, to: 1859 }, value: 1.4 }];
	expect(errorOf(warming, 1850, { decades })).toBeCloseTo(Math.sqrt((0.09 + 0.16) / 2), 12);
});

describe('with the real models and the real record', () => {
	let record: ObservedRecord;
	let total: Float64Array;
	let aerosol: Float64Array;
	let solve: (feedback: number, forcing: Float64Array) => Float64Array;
	beforeAll(async () => {
		vi.stubGlobal('fetch', staticFetch);
		record = readRecord((await loadObservations('http://app.test/model-packs/observations/manifest.json')).datasets);
		const run = await (await loadEngine()).run({ scenario: 'ssp245', outputs: ['forcing', AEROSOLS] });
		[total, aerosol] = [bandAt(run, 'forcing', 50), bandAt(run, AEROSOLS, 50)];
		const ebm = await instantiate(readFileSync(join(process.cwd(), 'src/lib/models/wasm/wdm-ebm.wasm')));
		solve = (feedback, forcing) => ebm.twoLayer({ params: { ...TWO_LAYER_DEFAULTS, feedback }, forcing, doublingForcing: DOUBLING }).surface;
		return () => vi.unstubAllGlobals();
	});
	const responses = (ecs: number): Responses => ({ start: 1750, total: annualMeans(solve(DOUBLING / ecs, total)), aerosol: annualMeans(solve(DOUBLING / ecs, aerosol)) });

	test('adding two answers is the same as solving for the two forcings added', () => {
		for (const [ecs, factor] of [[2, 0.4], [5.5, 1.7]] as const) {
			const direct = annualMeans(solve(DOUBLING / ecs, total.map((v, i) => v + (factor - 1) * aerosol[i]!)));
			const base = direct.slice(100, 151).reduce((a, b) => a + b, 0) / 51;
			warmingOf(responses(ecs), factor).forEach((v, i) => expect(Math.abs(v - (direct[i]! - base))).toBeLessThan(1e-9));
		}
	});

	test('the record has decades to 1850, and a spread from those that two datasets cover', () => {
		expect(record.decades.at(-1)!.years.from).toBeLessThan(1860);
		expect(record.compared).toBeGreaterThanOrEqual(12);
		expect(record.spread).toBeGreaterThan(0);
	});

	test('strong aerosol cooling goes with a sensitive climate: the trade-off the page is about', () => {
		const { pairs, best, close } = judge(new Map(stops(SENSITIVITY).map((ecs) => [ecs, responses(ecs)])), record);
		expect(pairs).toHaveLength(19 * 21);
		expect(best.close).toBe(true);
		expect(close.every((p) => p.error - best.error <= record.spread)).toBe(true);
		// At each sensitivity the best factor; it must not fall as sensitivity grows.
		const factors = stops(SENSITIVITY).map((ecs) => pairs.filter((p) => p.ecs === ecs).reduce((a, b) => (b.error < a.error ? b : a)).factor);
		factors.slice(1).forEach((f, i) => expect(f).toBeGreaterThanOrEqual(factors[i]!));
	});
});
