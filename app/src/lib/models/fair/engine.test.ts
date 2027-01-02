// The engine against the crate's golden files, with the real module and pack.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { nonCo2Species } from '../../budget/budget';
import { sha256Hex, VerifiedPack } from '../../packs/verified';
import { FairEngine, type ScenarioManifest } from './engine';
import { bandAt, periodSummary, valueAt } from './read';

// All of these run the model. The slowest, which run all 841 members, take 0.5 to 0.9 s on an idle machine of 4 cores,
// and 5 to 67 s at a load average of 27 to 55.
vi.setConfig({ testTimeout: 210_000, hookTimeout: 210_000 });

const app = process.cwd();
const golden = join(app, '../validation/fair/golden/fair-2.3');
const index = JSON.parse(readFileSync(join(golden, 'index.json'), 'utf8'));

function goldenArray(name: string): { data: Float64Array; shape: number[]; members: number[]; scenarios: string[] } {
	const entry = index.arrays.find((a: { run: string; name: string }) => a.run === 'deterministic' && a.name === name);
	const bytes = readFileSync(join(golden, entry.file));
	const length = entry.shape.reduce((a: number, b: number) => a * b, 1);
	const at = bytes.byteOffset + entry.offset * 8;
	return { ...entry, data: new Float64Array(bytes.buffer.slice(at, at + length * 8)) };
}

let engine: FairEngine;

beforeAll(async () => {
	vi.stubGlobal('fetch', async (url: string | URL) => new Response(readFileSync(join(app, 'static', new URL(url).pathname))));
	const pack = await VerifiedPack.open<ScenarioManifest>('http://app.test/model-packs/scenarios/manifest.json');
	const module = readFileSync(join(app, 'src/lib/models/wasm/wdm-fair.wasm'));
	engine = await FairEngine.load(module, { crate: 'wdm-fair', version: '0.1.0', sha256: await sha256Hex(module) }, pack);
});
afterAll(() => vi.unstubAllGlobals());

test('describes the pack', () => {
	const info = engine.info();
	expect(info.members).toBe(841);
	expect(info.scenarios).toHaveLength(8);
	expect(info.scenarios).toContainEqual({ id: 'ssp534-over', label: 'SSP5-3.4-overshoot' });
	expect(info.emissionYears).toEqual({ from: 1750, to: 2299 });
	expect(info.emittedSpecies).toHaveLength(51);
	expect(info.emittedSpecies).toContainEqual({ name: 'Sulfur', unit: 'Mt SO2/yr' });
});

test('member series equal the Python FaIR golden files within 1e-10', async () => {
	const temperature = goldenArray('temperature');
	const forcing = goldenArray('forcing_sum');
	const concentration = goldenArray('concentration');
	const gases = ['concentration:CO2', 'concentration:CH4', 'concentration:N2O'] as const;
	const steps = 551;
	let worst = 0;
	for (const [si, scenario] of temperature.scenarios.entries()) {
		for (const [mi, member] of temperature.members.entries()) {
			const at = si * temperature.members.length + mi;
			const ids = ['warming', 'forcing', ...gases] as const;
			const run = await engine.run({ scenario, members: { start: member, count: 1 }, baseline: null, outputs: [...ids], memberSeries: [...ids] });
			const close = (got: number, want: number) => {
				if (got !== want) worst = Math.max(worst, Math.abs(got - want) / Math.max(Math.abs(got), Math.abs(want)));
			};
			for (let t = 0; t < steps; t += 1) {
				close(run.series.warming!.members![t]!, temperature.data[(at * steps + t) * 3]!);
				close(run.series.forcing!.members![t]!, forcing.data[at * steps + t]!);
				for (const [i, id] of gases.entries()) close(run.series[id]!.members![t]!, concentration.data[(at * steps + t) * 3 + i]!);
			}
		}
	}
	// tolerance fair/fair-2.3: 1e-10
	expect(worst).toBeLessThan(1e-10);
});

// What the crate itself computes and prints, in Rust, for 2081–2100 relative to 1850–1900:
// `cargo test --release -p wdm-fair --test ensemble -- --nocapture`. Median, 5th, 95th percentile.
test.each([
	['ssp119', '1.54', '1.11', '2.23'],
	['ssp126', '1.83', '1.33', '2.60'],
	['ssp245', '2.53', '1.89', '3.46'],
	['ssp370', '3.14', '2.43', '3.98'],
	['ssp585', '3.91', '2.93', '5.19']
])('end-of-century warming for %s is the number the crate prints', async (scenario, ...want) => {
	const warming = periodSummary(await engine.run({ scenario }), 'warming', 2081, 2100);
	expect([50, 5, 95].map((p) => warming(p).toFixed(2))).toEqual(want);
});

test('a run is on 551 yearly points, relative to each member\'s own baseline', async () => {
	const run = await engine.run({ scenario: 'ssp245' });
	expect(run.years[0]).toBe(1750);
	expect(run.years).toHaveLength(551);
	expect(run.ecs).toHaveLength(841);
	// The baseline is each member's own, so bands over 1850–1900 centre on zero.
	const median = bandAt(run, 'warming', 50);
	expect(Math.abs(median.slice(100, 151).reduce((a, b) => a + b) / 51)).toBeLessThan(0.02);
	expect(valueAt(run, 'warming', 2100)).toBe(median[350]);
	expect(valueAt(run, 'warming', 2400)).toBeNaN();
});

test('chunks and subsets join up: members 60–69 are the same alone and in the whole', async () => {
	const all = await engine.run({ scenario: 'ssp126', memberSeries: ['warming'] });
	const some = await engine.run({ scenario: 'ssp126', memberSeries: ['warming'], members: { start: 60, count: 10 } });
	expect(some.series.warming!.members).toEqual(all.series.warming!.members!.slice(60 * 551, 70 * 551));
	expect(some.ecs).toEqual(all.ecs.slice(60, 70));
});

test('a sum of species is added up member by member', async () => {
	const ids = ['speciesForcing:CH4', 'speciesForcing:N2O', 'speciesForcing:CH4+N2O'] as const;
	const run = await engine.run({ scenario: 'ssp245', outputs: [...ids], memberSeries: [...ids], members: { start: 0, count: 5 } });
	const [ch4, n2o, sum] = ids.map((id) => run.series[id]!.members!);
	sum!.forEach((v, i) => expect(v).toBe(ch4![i]! + n2o![i]!));
});

test.each([
	'airborneEmissions:Sulfur',
	'airborneFraction:Sulfur',
	'concentration:Sulfur',
	'speciesForcing:Sulfur',
	'concentration:Ozone',
	'speciesForcing:CO2 FFI',
	'speciesForcing:Equivalent effective stratospheric chlorine',
	'airborneEmissions:Equivalent effective stratospheric chlorine',
	'airborneFraction:Solar'
] as const)('refuses an undefined output %s before the first chunk', async (id) => {
	const checkpoint = vi.fn(async () => {});
	await expect(engine.run({ scenario: 'ssp245', outputs: [id] }, checkpoint)).rejects.toThrow(id);
	expect(checkpoint).not.toHaveBeenCalled();
});

test('names the unsupported term in a forcing sum requested through memberSeries', async () => {
	await expect(engine.run({ scenario: 'ssp245', memberSeries: ['speciesForcing:CO2+Sulfur'] })).rejects.toThrow('speciesForcing:Sulfur');
});

test('returns airborne CO2 and the calculated concentration of stratospheric chlorine', async () => {
	const ids = ['airborneEmissions:CO2', 'airborneFraction:CO2', 'concentration:Equivalent effective stratospheric chlorine'] as const;
	const run = await engine.run({ scenario: 'ssp245', outputs: [...ids], members: { start: 0, count: 1 } });
	for (const id of ids) expect(valueAt(run, id, 2020)).toBeGreaterThan(0);
});

test('CO2, aerosol and non-CO2 forcing sums used by the pages agree with their parts', async () => {
	const radiation = 'speciesForcing:Aerosol-radiation interactions';
	const cloud = 'speciesForcing:Aerosol-cloud interactions';
	const aerosols = 'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions';
	const other = `speciesForcing:${nonCo2Species(engine.info().species).join('+')}` as const;
	const run = await engine.run({
		scenario: 'ssp245',
		members: { start: 0, count: 1 },
		outputs: ['forcing', 'speciesForcing:CO2', 'speciesForcing:Solar+Volcanic', radiation, cloud, aerosols, other]
	});
	const co2 = valueAt(run, 'speciesForcing:CO2', 2020);
	expect(co2).toBeGreaterThan(0);
	expect(valueAt(run, aerosols, 2020)).toBeLessThan(0);
	expect(valueAt(run, aerosols, 2020)).toBe(valueAt(run, radiation, 2020) + valueAt(run, cloud, 2020));
	expect(co2 + valueAt(run, other, 2020) + valueAt(run, 'speciesForcing:Solar+Volcanic', 2020)).toBeCloseTo(valueAt(run, 'forcing', 2020), 10);
});

test('emissions edits change the run from their first year on, and leave the base scenario alone', async () => {
	const few = { start: 0, count: 20 };
	const before = await engine.run({ scenario: 'ssp245', members: few });
	const edits = [{ kind: 'scale' as const, species: 'CO2 FFI', from: 2030, to: 2299, factor: 0 }];
	const cut = await engine.run({ scenario: 'ssp245', members: few, edits });
	const after = await engine.run({ scenario: 'ssp245', members: few });
	expect(after.series).toEqual(before.series);
	expect(valueAt(cut, 'warming', 2030)).toBe(valueAt(before, 'warming', 2030));
	expect(valueAt(cut, 'warming', 2100)).toBeLessThan(valueAt(before, 'warming', 2100) - 0.3);
	expect(cut.inputs.edits).toEqual(edits);
});

test('replacing a series with itself changes nothing', async () => {
	const { years, series } = await engine.emissions({ scenario: 'ssp370', species: ['CH4', 'CO2', 'CO2 FFI', 'CO2 AFOLU'] });
	expect(years[0]).toBe(1750);
	series.CO2!.forEach((v, i) => expect(v).toBe(series['CO2 FFI']![i]! + series['CO2 AFOLU']![i]!));
	const few = { start: 0, count: 3 };
	const plain = await engine.run({ scenario: 'ssp370', members: few });
	const same = await engine.run({ scenario: 'ssp370', members: few, edits: [{ kind: 'replace', species: 'CH4', from: 1750, values: [...series.CH4!] }] });
	expect(same.series).toEqual(plain.series);
});

test('edited emissions are returned as the model is given them', async () => {
	const edits = [
		{ kind: 'replace' as const, species: 'CO2 FFI', from: 2050, values: [1, 2] },
		{ kind: 'scale' as const, species: 'CO2 FFI', from: 2051, to: 2051, factor: 10 }
	];
	const { series } = await engine.emissions({ scenario: 'ssp245', edits, species: ['CO2 FFI'] });
	expect([...series['CO2 FFI']!.slice(300, 302)]).toEqual([1, 20]);
});

test('refuses requests it cannot honour', async () => {
	const edit = (e: object) => engine.run({ scenario: 'ssp245', edits: [e as never] });
	await expect(edit({ kind: 'scale', species: 'CO2', from: 2030, to: 2040, factor: 0 })).rejects.toThrow('edit those');
	await expect(edit({ kind: 'scale', species: 'Ozone', from: 2030, to: 2040, factor: 0 })).rejects.toThrow('cannot be edited');
	await expect(edit({ kind: 'scale', species: 'CH4', from: 2030, to: 2300, factor: 0 })).rejects.toThrow('not a range');
	await expect(edit({ kind: 'replace', species: 'CH4', from: 2030, values: [NaN] })).rejects.toThrow('finite');
	await expect(engine.run({ scenario: 'ssp999' })).rejects.toThrow('unknown scenario');
	await expect(engine.run({ scenario: 'ssp245', members: { start: 800, count: 100 } })).rejects.toThrow('841');
	await expect(engine.run({ scenario: 'ssp245', outputs: ['rain' as never] })).rejects.toThrow('unknown output');
	await expect(engine.run({ scenario: 'ssp245', outputs: ['concentration:XYZ'] })).rejects.toThrow('unknown species');
	await expect(engine.run({ scenario: 'ssp245', periods: [{ from: 2290, to: 2300 }] })).rejects.toThrow('outside');
});

test.each([
	{ periods: [{ from: 2081.5, to: 2100 }] },
	{ periods: [{ from: 2021, to: 2040 }, { from: 2081, to: 2100.5 }] },
	{ baseline: { from: 1850.5, to: 1900 } },
	{ baseline: { from: 1850, to: 1900.5 } }
])('refuses fractional years before the first chunk for %j', async (request) => {
	let calls = 0;
	const checkpoint = async () => {
		calls += 1;
	};
	await expect(engine.run({ scenario: 'ssp245', ...request }, checkpoint)).rejects.toThrow('whole years');
	expect(calls).toBe(0);
});

test('a checkpoint that throws stops the run between chunks', async () => {
	let calls = 0;
	const stop = async () => {
		calls += 1;
		if (calls === 3) throw new Error('stop');
	};
	await expect(engine.run({ scenario: 'ssp245' }, stop)).rejects.toThrow('stop');
	expect(calls).toBe(3);
});
