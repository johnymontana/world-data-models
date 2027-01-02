// Every function that describes a run, with the real models: what it records
// leads to an entry of the knowledge graph, and is enough to run the model
// again and get the same numbers.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { instantiate, TWO_LAYER_DEFAULTS, type Ebm, type LatitudeParams, type StartName, type SweepRequest, type TwoLayerParams } from '../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { instantiate as instantiateInundation } from '../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
import { connectCoast, waterMm } from '../coast/grid';
import { describeInundationRun, inundationModule, inundationService, type ConnectedWindow } from '../models/inundation';
import { describePassageRun, describeSweepRun, describeTwoLayerRun, forcingOf, type PassageStart, type SimpleForcing } from '../models/ebm/describe';
import { passage } from '../models/ebm/passage';
import { instantiate as instantiateSd } from '../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { compile } from '../models/sd/compiler';
import { describeWorld3Run } from '../models/sd/describe';
import { packDirectory, readGraph } from '../models/sd/testing';
import { describeFairRun } from '../models/fair/describe';
import { FairEngine, type ScenarioManifest } from '../models/fair/engine';
import { bandAt } from '../models/fair/read';
import type { FairInputs, FairRequest, FairRun } from '../models/fair/types';
import { sha256Hex, VerifiedPack } from '../packs/verified';
import { RuntimeError, type Params } from '../runtime';
import { inputsHash, RunRegistry, type NewRun, type RecordedRun } from '../session/run-registry';
import { AFOLU, co2Edits, FFI, SAME_OTHERS } from '../experiments/how-much-carbon-is-left/carbon';
import { CO2, noMoreCo2, SULPHUR, sulphurEdits } from '../experiments/how-much-warming-do-aerosols-hide/aerosols';
import { fairEdits, pathway } from '../budget/budget';
import { describeSketchRun } from '../budget/describe';
import { parseGlobal } from '../budget/packs';
import { describeSensitivityRun, FORCING, sensitivityInputs, sensitivityRecord } from '../experiments/how-sensitive-is-the-climate/describe';
import { AEROSOL, annualMeans, BASELINE, judge, LATE, readRecord, stops, type Responses } from '../experiments/how-sensitive-is-the-climate/fit';
import { parseObservations, type ObservationsManifest } from '../observations/pack';
import { INDICATORS } from '../observations/indicators';
import { inputLines } from './inputs';
import { differenceOf, RUN_MODELS, soleModel } from './models';

// Loading the models and the engine takes longest: the slowest test took 2.2 s at a load average of 26 on 4 cores.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const app = process.cwd();
const wasm = (crate: string) => readFileSync(join(app, `src/lib/models/wasm/${crate}.wasm`));
const inKnowledge = new Set(
	readFileSync(join(app, 'static/packs/knowledge/nodes.Model.jsonl'), 'utf8')
		.trim()
		.split('\n')
		.map((line) => (JSON.parse(line) as { key: string }).key)
);

let fair: FairEngine;
let ebm: Ebm;
let module: { crate: string; version: string; sha256: string };
let registry: RunRegistry;

beforeAll(async () => {
	vi.stubGlobal('fetch', async (url: string | URL) => new Response(readFileSync(join(app, 'static', new URL(url).pathname))));
	const pack = await VerifiedPack.open<ScenarioManifest>('http://app.test/model-packs/scenarios/manifest.json');
	fair = await FairEngine.load(wasm('wdm-fair'), { crate: 'wdm-fair', version: '0.1.0', sha256: await sha256Hex(wasm('wdm-fair')) }, pack);
	ebm = await instantiate(wasm('wdm-ebm'));
	module = { crate: 'wdm-ebm', version: '0.1.0', sha256: await sha256Hex(wasm('wdm-ebm')) };

	initSync({ module: readFileSync(createRequire(import.meta.url).resolve('@relate/relate-wasm/relate_bg.wasm')) });
	const db = new RelateDb(false, undefined, {});
	const run = async (_store: string, cypher: string, params?: Params) => {
		const envelope = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
		if (envelope.error) throw new RuntimeError('engine', envelope.error);
		return { columns: envelope.columns, rows: envelope.rows, elapsedMs: 0 };
	};
	registry = new RunRegistry({ query: run, execute: run, subscribe: () => () => {} }, async () => {});
});
afterAll(() => vi.unstubAllGlobals());

// ---- running again from what is stored, and from nothing else ----

const fairAgain = (run: Pick<RecordedRun, 'scenario' | 'inputs'>, outputs: Partial<FairRequest>) =>
	fair.run({ ...outputs, scenario: run.scenario!.id, ...(run.inputs as Omit<FairInputs, 'scenario'>) });

function passageAgain({ inputs }: RecordedRun): NewRun {
	const { params, start, bands } = inputs as { params: LatitudeParams; start: PassageStart; bands: number };
	const from = 'reference' in start ? ebm.equilibrium({ start: start.reference }).temperature : start.temperature;
	return describePassageRun(module, { params, start }, passage(ebm, { params, start: from, bands }));
}

function sweepAgain({ inputs }: RecordedRun): NewRun {
	const { run: _run, ...request } = inputs as { run: string } & Required<SweepRequest>;
	return describeSweepRun(module, { ...request, params: { ...ebm.defaults, ...request.params } }, ebm.sweep(request));
}

async function twoLayerAgain(run: RecordedRun): Promise<NewRun> {
	const { params, doublingForcing, forcing } = run.inputs as { params: TwoLayerParams; doublingForcing: number; forcing: SimpleForcing | { kind: 'fair'; percentile: number; inputs: object } };
	const source = forcing.kind === 'fair' ? await fairAgain({ scenario: run.scenario, inputs: forcing.inputs }, { outputs: ['forcing'], percentiles: [forcing.percentile] }) : null;
	const series = source ? bandAt(source, 'forcing', 50) : forcingOf(forcing as SimpleForcing).forcing;
	return describeTwoLayerRun(module, { params, doublingForcing, forcing: source ?? (forcing as SimpleForcing) }, ebm.twoLayer({ params, doublingForcing, forcing: series }));
}

// ---- the runs ----

/** By the name of the function that describes it. */
const covered = new Map<string, NewRun[]>();

async function checkAgain(by: string, run: NewRun, again: (record: RecordedRun) => NewRun | Promise<NewRun>) {
	covered.set(by, [...(covered.get(by) ?? []), run]);
	const { id } = await registry.record(run);
	const stored = (await registry.get(id))!;
	const repeated = await again(stored);
	expect(stored.summary.length).toBeGreaterThan(0);
	// `toEqual` takes NaN for NaN; `Object.is` is bit for bit for everything else a model gives.
	expect(stored.summary.every(({ value }) => Number.isFinite(value))).toBe(true);
	expect(repeated.summary.map((s) => s.name)).toEqual(run.summary.map((s) => s.name));
	repeated.summary.forEach((s, i) => expect(Object.is(s.value, stored.summary[i]!.value), `${s.name}: ${s.value} and ${stored.summary[i]!.value}`).toBe(true));
	expect((await registry.record(repeated)).inputsHash).toBe(stored.inputsHash);
}

const members = { start: 0, count: 12 };
const edits = [
	{ kind: 'scale' as const, species: 'CH4', from: 2030, to: 2299, factor: 1 / 3 },
	{ kind: 'replace' as const, species: 'CO2 FFI', from: 2027, values: Array.from({ length: 40 }, (_, i) => 37.123456789 / (1 + i / 7)) }
];

test('a FaIR run is repeated from its record bit for bit, edits, baseline and variability included', async () => {
	const asked = { outputs: ['warming' as const, 'concentration:CO2' as const], periods: [{ from: 2081, to: 2100 }, { from: 2030, to: 2030 }] };
	for (const request of [{ scenario: 'ssp245', members }, { scenario: 'ssp585', edits, members, internalVariability: true, baseline: { from: 1961, to: 1990 } }]) {
		await checkAgain('describeFairRun', describeFairRun(await fair.run({ ...asked, ...request })), async (stored) => describeFairRun(await fairAgain(stored, asked)));
	}
});

test('the carbon and aerosol experiments reproduce each kind of FaIR result from the saved edits', async () => {
	const co2 = await fair.emissions({ scenario: 'ssp585', species: [FFI, AFOLU] });
	const paths = await fair.emissions({ scenario: 'ssp245', species: [SULPHUR, ...CO2] });
	const requests: FairRequest[] = [
		{ scenario: 'ssp585', percentiles: [50] },
		{ scenario: SAME_OTHERS, percentiles: [50], edits: co2Edits(co2) },
		...[[], noMoreCo2(paths), ...[2030, 2060].map((by) => sulphurEdits(paths, { factor: 0.2, by }))].map((edits): FairRequest =>
			({ scenario: 'ssp245', edits, memberSeries: ['warming'] }))
	];
	for (const request of requests) {
		const run = describeFairRun(await fair.run({ ...request, members }));
		await checkAgain('describeFairRun', run, async (saved) => {
			const outputs = request.percentiles ? { percentiles: [50] } : { memberSeries: ['warming' as const] };
			return describeFairRun(await fairAgain(saved, outputs));
		});
	}
});

test('a climate is repeated from its record bit for bit, whichever climate it started from', async () => {
	const today = ebm.equilibrium({ start: 'today' }).temperature;
	const cold = { ...ebm.defaults, solarConstant: 1300.1, co2: ebm.defaults.co2Reference * 2 ** -0.75 };
	for (const reference of ['today', 'hot', 'snowball'] as StartName[]) {
		const start = ebm.equilibrium({ start: reference }).temperature;
		await checkAgain('describePassageRun', describePassageRun(module, { params: cold, start: { reference } }, passage(ebm, { params: cold, start })), passageAgain);
	}
	const before = ebm.equilibrium({ params: { solarConstant: 1290.3 }, start: today }).temperature;
	const carried = describePassageRun(module, { params: cold, start: { temperature: Array.from(before) } }, passage(ebm, { params: cold, start: before }));
	await checkAgain('describePassageRun', carried, passageAgain);
});

test.each([
	['solarConstant', 1900, 1100, 'hot'],
	['co2', 5, 5_000_000, 'snowball']
] as const)('a sweep of %s is repeated from its record bit for bit, without its own setting', async (variable, first, last, start) => {
	const params = { ...ebm.defaults, diffusivity: 0.57, co2: 400, solarConstant: 1350 };
	const request = { variable, first, last, start, points: 15 };
	const run = describeSweepRun(module, { ...request, params }, ebm.sweep({ ...request, params }));
	expect(run.summary.some((s) => s.name.startsWith('tipping point'))).toBe(true);
	expect((run.inputs as { params: object }).params).not.toHaveProperty(variable);
	await checkAgain('describeSweepRun', run, sweepAgain);
});

test('a two-layer run is repeated from its record bit for bit, with a formula or with FaIR’s forcing', async () => {
	const params = { ...TWO_LAYER_DEFAULTS, feedback: 1.07, efficacy: 1.28 };
	for (const forcing of [{ kind: 'step', level: 3.93, years: 300 }, { kind: 'ramp', level: 2.71, years: 300, rampYears: 70 }] as SimpleForcing[]) {
		const run = ebm.twoLayer({ params, doublingForcing: 3.93, forcing: forcingOf(forcing).forcing });
		const described = describeTwoLayerRun(module, { params, doublingForcing: 3.93, forcing }, run);
		expect(described.summary.filter((s) => s.unit === '°C' && s.name.includes('temperature')).map((s) => s.name)).toEqual([
			'surface temperature change since year 0, year 300', 'deep-ocean temperature change since year 0, year 300'
		]);
		expect(await inputsHash(described)).toBe(await inputsHash({
			model: module, scenario: null, inputs: { run: 'twoLayer', params, doublingForcing: 3.93, forcing }, packs: []
		}));
		await checkAgain('describeTwoLayerRun', described, twoLayerAgain);
	}
	const source: FairRun = await fair.run({ scenario: 'ssp126', edits, members, outputs: ['warming', 'forcing'] });
	const run = describeTwoLayerRun(module, { params, doublingForcing: 3.93, forcing: source }, ebm.twoLayer({ params, doublingForcing: 3.93, forcing: bandAt(source, 'forcing', 50) }));
	expect(run.scenario).toEqual({ id: 'ssp126', label: 'SSP1-2.6' });
	expect(run.packs).toEqual(source.packs);
	expect(run.summary[0]!.name).toBe('warming 2081–2100 relative to the 1850–1900 mean');
	expect(run.summary.map((s) => s.name)).toEqual(expect.arrayContaining([
		'surface temperature change since year 1750, year 2300', 'deep-ocean temperature change since year 1750, year 2300'
	]));
	// Reconstruct the input object used before the temperature labels changed.
	const { scenario: _scenario, ...inputs } = source.inputs;
	const { crate, version, sha256 } = source.model;
	expect(await inputsHash(run)).toBe(await inputsHash({
		model: module, scenario: { id: 'ssp126', label: 'SSP1-2.6' }, packs: source.packs,
		inputs: { run: 'twoLayer', params, doublingForcing: 3.93,
			forcing: { kind: 'fair', output: 'forcing', percentile: 50, model: { crate, version, sha256 }, inputs } }
	}));
	await checkAgain('describeTwoLayerRun', run, twoLayerAgain);
});

test('the run of a sketched path is repeated from its record, peaks of warming included, and names the emissions it starts from', async () => {
	const history = parseGlobal(readFileSync(join(app, '../packs/emissions-history/global.csv'), 'utf8'));
	const sketch = { shape: 'linear' as const, cutsFrom: 2027, netZero: 2050 };
	const within = { from: 2027, to: 2100 };
	const emissions = { name: 'emissions-history', sha256: 'e' };
	const edits = fairEdits(history, pathway(history.at(-1)!.total, sketch, within.from, within.to), 2299);
	const asked = { outputs: ['warming' as const], memberSeries: ['warming' as const], percentiles: [5, 17, 50, 83, 95], periods: [{ from: 2025, to: 2025 }] };
	const run = await fair.run({ ...asked, scenario: 'ssp126', edits, members });
	const described = describeSketchRun(run, sketch, within, emissions);
	expect(described.inputs).toMatchObject({ sketch });
	expect(described.packs).toEqual([...run.packs, { ...emissions, files: ['global.csv'] }]);

	// The median peak, worked out here: each member's highest start of a year, 2027 to 2100, and the mean of the middle two of twelve.
	const { members: series } = run.series.warming!;
	const steps = run.years.length;
	const peaks = Array.from({ length: members.count }, (_, m) => Math.max(...Array.from(run.years).flatMap((year, t) => (year >= 2027 && year <= 2100 ? [series![m * steps + t]!] : [])))).sort((a, b) => a - b);
	expect(described.summary.find((s) => s.name === 'peak warming 2027-2100 p50')!.value).toBeCloseTo((peaks[5]! + peaks[6]!) / 2, 12);

	await checkAgain('describeSketchRun', described, async (stored) => describeSketchRun(await fairAgain(stored, asked), (stored.inputs as { sketch: typeof sketch }).sketch, within, emissions));
});

test('a flood repeats bit for bit from the verified terrain and a fixed or assessed rise', async () => {
	vi.stubGlobal('location', { href: 'http://app.test/' });
	const module = inundationModule();
	const bytes = wasm(module.crate);
	expect(await sha256Hex(bytes)).toBe(module.sha256);
	const inundation = await instantiateInundation(bytes);
	// Take the page's actual request and run the module here, in place of
	// sending the buffers to a worker. Reopen the pack for every replay.
	const connect = vi.spyOn(inundationService(), 'connect').mockResolvedValue({} as ConnectedWindow);
	const fetches = vi.spyOn(globalThis, 'fetch');
	async function repeat(name: string, id: string | undefined, inputs: { riseMm: number; projectionYear?: number; quantile?: string }) {
		fetches.mockClear();
		const grid = await connectCoast(`http://app.test/model-packs/${name}/manifest.json`);
		const paths = fetches.mock.calls.map(([url]) => new URL(String(url)).pathname.split(`/${name}/`)[1]!);
		expect(grid.files).toEqual(paths.filter((p) => p !== 'manifest.json').sort());
		const choice = id ? grid.projections.find((p) => p.scenario === id && p.year === inputs.projectionYear && p.quantile === inputs.quantile) : undefined;
		if (id) expect(choice?.riseMm).toBe(inputs.riseMm);
		const riseMm = choice?.riseMm ?? inputs.riseMm;
		const water = waterMm(grid.manifest, riseMm);
		const request = connect.mock.lastCall![0];
		const model = inundation.connect(request);
		try {
			const { area, landCells } = model.flooded(water, request.bounds);
			return describeInundationRun(module, grid, { riseMm, water, areaM2: area, floodedCells: landCells }, choice);
		} finally {
			model.free();
		}
	}
	try {
		const pack = 'coast-charleston';
		const fixed = await repeat(pack, undefined, { riseMm: 986 });
		const assessed = await repeat(pack, 'ssp585', { riseMm: 986, projectionYear: 2100, quantile: 'p50' });
		expect(assessed.scenario).toEqual({ id: 'ssp585', label: 'SSP5-8.5' });
		expect(assessed.inputs).toMatchObject({ neighbours: 8, datum: 'EGM2008', waterMm: 699, projectionYear: 2100, quantile: 'p50' });
		expect(assessed.packs[0]!.files).toContain('sea-level.csv');
		expect(fixed.packs[0]!.files).not.toContain('sea-level.csv');
		expect(fixed.scenario).toBeNull();
		expect(fixed.summary).toEqual(assessed.summary);
		expect(fixed.summary[0]!.value).toBeGreaterThan(0);
		for (const run of [fixed, assessed]) {
			await checkAgain('describeInundationRun', run, async (stored) => {
				const replay = await repeat(stored.packs[0]!.name, stored.scenario?.id, stored.inputs as Parameters<typeof repeat>[2]);
				expect(replay.packs).toEqual(stored.packs);
				return replay;
			});
		}
	} finally {
		connect.mockRestore();
		fetches.mockRestore();
	}
});

test('one sensitivity record repeats FaIR, both forcings at every sensitivity and the comparison with the observed decades', async () => {
	const url = 'http://app.test/model-packs/observations/manifest.json';
	const { observations, record } = await sensitivityRecord(url);
	const source = await fair.run({ scenario: 'ssp245', members, outputs: [FORCING.output, FORCING.aerosols], percentiles: [FORCING.percentile] });
	const responses = (run: FairRun, { params, doublingForcing, sensitivities, forcing }: ReturnType<typeof sensitivityInputs>) => {
		const byEcs = new Map<number, Responses>();
		for (const ecs of sensitivities) {
			const settings = { ...params, feedback: doublingForcing / ecs };
			const solve = (field: typeof forcing.output | typeof forcing.aerosols) =>
				annualMeans(ebm.twoLayer({ params: settings, doublingForcing, forcing: bandAt(run, field, forcing.percentile) }).surface);
			byEcs.set(ecs, { start: run.years[0]!, total: solve(forcing.output), aerosol: solve(forcing.aerosols) });
		}
		return byEcs;
	};
	const fit = judge(responses(source, sensitivityInputs(source)), record);
	const described = describeSensitivityRun(module, source, observations, { record, ...fit });
	expect(inputLines(described).find((l) => l.label === 'Forcing')!.value).toContain('total forcing and aerosol forcing separately');
	expect(inputLines(described).find((l) => l.label === 'Module of that FaIR run')!.value).toContain(source.model.sha256);
	expect(fit.pairs).toHaveLength(399);
	expect(described.summary.find((s) => s.name === 'RMS error of the best pair')!.value).toBe(fit.best.error);

	await checkAgain('describeSensitivityRun', described, async (stored) => {
		const inputs = stored.inputs as ReturnType<typeof sensitivityInputs>;
		const { forcing } = inputs;
		expect(inputs.sensitivities).toHaveLength(19);
		expect(inputs.factors).toEqual(stops(AEROSOL));
		expect(inputs.baseline).toEqual(BASELINE);
		expect(inputs.late).toEqual(LATE);
		expect(inputs.alignment).toEqual(INDICATORS.find((i) => i.id === 'temperature')!.alignment);
		expect(forcing.output).toBe('forcing');
		expect(forcing.aerosols).toBe('speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions');
		const again = await fairAgain(
			{ scenario: stored.scenario, inputs: forcing.inputs },
			{ outputs: [forcing.output, forcing.aerosols], percentiles: [forcing.percentile] }
		);
		expect(again.model).toMatchObject(forcing.model);
		const used = stored.packs.find((pack) => pack.name === 'observations')!;
		const pack = await VerifiedPack.open<ObservationsManifest>(url);
		expect(pack.sha256).toBe(used.sha256);
		expect(used.files).toHaveLength(4);
		const datasets = await Promise.all(used.files!.map(async (path) => ({
			info: pack.manifest.files.find((info) => info.path === path)!,
			rows: parseObservations(await pack.text(path))
		})));
		const observed = readRecord(datasets);
		return describeSensitivityRun(module, again, used, { record: observed, ...judge(responses(again, inputs), observed) });
	});
});

test('a World3 policy run is repeated from its saved levers and names the graph pack', async () => {
	const graph = readGraph();
	const bytes = wasm('wdm-sd');
	const sd = await instantiateSd(bytes);
	const pack = { name: 'systems-world3', sha256: await sha256Hex(readFileSync(join(packDirectory, 'manifest.json'))) };
	const modules = JSON.parse(readFileSync(join(app, 'src/lib/models/wasm/index.json'), 'utf8'));
	const module = modules.find((m: { crate: string }) => m.crate === 'wdm-sd');
	const { program, names } = compile(graph, { pyear: 2000, nruf2: 0.5 });
	const values = sd.run(program);
	const record = describeWorld3Run(module, pack, graph, { names, values });
	expect(record.model).toMatchObject({ sha256: await sha256Hex(bytes), name: 'world3' });
	expect(record.packs).toEqual([pack]);
	expect(record.summary).toHaveLength(5);
	const factor = (i: number) => values[i * names.length + names.indexOf('nruf')];
	expect(factor(200)).toBe(1);
	expect(factor(201)).toBe(0.5);
	await checkAgain('describeWorld3Run', record, (stored) => {
		const { levers } = stored.inputs as { levers: Record<string, number> };
		expect(Object.keys(levers)).toHaveLength(7);
		expect(levers).toMatchObject({ pyear: 2000, nruf2: 0.5, nri: 1e12 });
		const graph = readGraph();
		const compiled = compile(graph, levers);
		const replay = sd.run(compiled.program);
		expect(Buffer.from(values.buffer).equals(Buffer.from(replay.buffer))).toBe(true);
		return describeWorld3Run(module, pack, graph, { names: compiled.names, values: replay });
	});
});

test('the numbers in the words about the latitude model are the module’s defaults', () => {
	const { text } = differenceOf('budyko-ebm')!;
	expect(text).toContain(`${ebm.defaults.emissionAtZero} W m⁻² sent to space at 0 °C and ${ebm.defaults.emissionSlope} W m⁻² more`);
});

// ---- the join with the knowledge graph ----

test('every function that describes a run names a crate and a model that are in the table and in the knowledge graph', () => {
	// Runs after the tests above, which call each of them. A new one has to be added there.
	const modules = import.meta.glob<Record<string, unknown>>(['../models/*/describe.ts', '../budget/describe.ts', '../experiments/**/describe.ts'], { eager: true });
	const functions = Object.values(modules).flatMap((m) => Object.keys(m).filter((name) => /^describe.*Run$/.test(name)));
	expect([...covered.keys()].sort()).toEqual(functions.sort());
	for (const [by, runs] of covered) {
		for (const { model } of runs) {
			expect(RUN_MODELS.some((m) => m.crate === model.crate && m.model === model.name), by).toBe(true);
			expect(inKnowledge.has(model.name!), `${by}: no Model "${model.name}" in knowledge`).toBe(true);
		}
	}
});

test('every crate and model of the table resolves, and a crate alone only if it has one model', () => {
	for (const { crate, model } of RUN_MODELS) expect(inKnowledge.has(model), `${crate}: ${model}`).toBe(true);
	expect(soleModel('wdm-fair')).toBe('fair');
	expect(soleModel('wdm-ebm')).toBeUndefined();
	expect(soleModel('no-such-crate')).toBeUndefined();
});
