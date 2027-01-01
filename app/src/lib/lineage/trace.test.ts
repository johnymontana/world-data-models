// The trace against the packs of this repository and the knowledge graph's own
// nodes, in the real engine.

import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, expect, test, vi } from 'vitest';
import { describeLicence, type LicenceEntry } from '../packs/licence';
import type { Params } from '../runtime';
import type { RecordedRun } from '../session/run-registry';
import { exportRun } from './export';
import { inputLines } from './inputs';
import { narrow, packFacts, upstreamsOf, type SourceFact } from './pack-facts';
import { NO_ENTRIES, readEntries, traceRun } from './trace';

// `beforeAll` and the first query wait for the engine to start.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = join(process.cwd(), '..');
const facts = (path: string) => {
	const bytes = readFileSync(join(root, path));
	return packFacts(JSON.parse(bytes.toString('utf8')), { url: `http://app.test/${path}`, sha256: createHash('sha256').update(bytes).digest('hex') });
};
const scenarios = facts('packs/scenarios/manifest.json');

const run: RecordedRun = {
	id: 'run-1',
	recordedAt: '2027-01-01T00:00:00.000Z',
	inputsHash: 'hash',
	model: { crate: 'wdm-fair', version: '0.1.0', sha256: 'module', name: 'fair' },
	scenario: { id: 'ssp245', label: 'SSP2-4.5' },
	inputs: {
		edits: [{ kind: 'scale', species: 'CH4', from: 2030, to: 2299, factor: 0.5 }, { kind: 'replace', species: 'CO2 FFI', from: 2027, values: [40, 20, -1.5] }],
		baseline: { from: 1850, to: 1900 },
		members: { start: 0, count: 841 },
		internalVariability: false
	},
	packs: [{ name: 'scenarios', sha256: scenarios.sha256 }],
	summary: [{ name: 'warming 2081-2100 p50', value: 2.5, unit: '°C' }],
	stored: true,
	pin: null
};

let query: (cypher: string, params?: Params) => Promise<{ columns: string[]; rows: Record<string, unknown>[]; elapsedMs: number }>;

beforeAll(async () => {
	initSync({ module: readFileSync(createRequire(import.meta.url).resolve('@relate/relate-wasm/relate_bg.wasm')) });
	const db = new RelateDb(false, undefined, {});
	query = async (cypher, params) => {
		const envelope = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
		if (envelope.error) throw new Error(envelope.error);
		return { columns: envelope.columns, rows: envelope.rows, elapsedMs: 0 };
	};
	const pack = join(root, 'app/static/packs/knowledge');
	const rows = (file: string) => readFileSync(join(pack, file), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
	for (const label of ['Model', 'Scenario', 'Dataset', 'Source']) await query(`UNWIND $rows AS row CREATE (n:${label}) SET n = row`, { rows: rows(`nodes.${label}.jsonl`) });
	for (const label of ['Model', 'Scenario', 'Dataset']) {
		await query(`UNWIND $rows AS row MATCH (a:${label} {key: row.a}), (b:Source {key: row.b}) CREATE (a)-[:DESCRIBED_IN]->(b)`, { rows: rows(`rels.${label}.DESCRIBED_IN.Source.jsonl`) });
	}
});

test('a run leads to its model, scenario and dataset, and through its pack to each file’s source, DOI, licence and checksum', async () => {
	const entries = await readEntries(run, query);
	const trace = traceRun(run, entries, new Map([['scenarios', scenarios]]), { sha256: 'module' });
	expect(trace.model).toMatchObject({ current: true, entry: { key: 'fair' } });
	expect(trace.model.entry!.sources.map((s) => s.doi)).toContain('10.5194/gmd-14-3007-2021');
	expect(trace.scenario!.entry!.key).toBe('ssp245');
	const [pack] = trace.packs;
	expect(pack).toMatchObject({ name: 'scenarios', changed: false, problem: '', dataset: { key: 'fair-scenarios-pack' } });
	// The shared files and the scenario's own, not the other seven scenarios'.
	expect(pack!.facts!.files.map((f) => f.path).filter((p) => p.startsWith('emissions_'))).toEqual(['emissions_historical.csv', 'emissions_ssp245.csv']);
	const calibration = pack!.facts!.files.find((f) => f.path === 'calibrated_constrained_parameters.csv')!;
	expect(calibration.sources).toMatchObject([{ doi: '10.5281/zenodo.10566813', version: '1.4.1' }]);
	expect(describeLicence(calibration.licence!).label).toBe('CC BY 4.0');
	expect(calibration.sha256).toBe(createHash('sha256').update(readFileSync(join(root, 'packs/scenarios', calibration.path))).digest('hex'));
	expect(upstreamsOf(pack!.facts!).map((s) => s.doi)).toContain('10.5281/zenodo.4589756');
});

test('a pack or a module that has changed since the run is said to have, and one that cannot be read says why', () => {
	const old = { ...run, packs: [{ name: 'scenarios', sha256: 'older' }, { name: 'gone', sha256: 'x' }] };
	const trace = traceRun(old, NO_ENTRIES, new Map<string, typeof scenarios | Error>([['scenarios', scenarios], ['gone', new Error('HTTP 404')]]), null, 'no store');
	expect(trace.model).toEqual({ entry: null, differs: null, current: false });
	expect(trace.packs.map(({ changed, problem, facts }) => [changed, problem, facts === null])).toEqual([[true, '', false], [false, 'HTTP 404', true]]);
	expect(trace.problem).toBe('no store');
});

test('the inputs read as text', () => {
	expect(inputLines(run).map((l) => `${l.label}: ${l.value}`)).toEqual([
		'Edit 1: CH4 times 0.5, 2030 to 2299',
		'Edit 2: CO2 FFI replaced, 2027 to 2029: 40 in the first year, −1.5 in the last',
		'Warming relative to: each member’s mean over 1850–1900',
		'Ensemble members: 841, from number 1',
		'Natural variability: no'
	]);
	expect(inputLines({ ...run, inputs: { ...(run.inputs as object), turnover: { case: 'cars' } } }).at(-1)).toEqual({ label: 'Made from the stock of equipment', value: '{"case":"cars"}' });
	const other = { model: { crate: 'wdm-new', version: '1', sha256: 'x' }, inputs: { alpha: 1, deep: { b: [2] } } };
	expect(inputLines(other)).toEqual([{ label: 'alpha', value: '1' }, { label: 'deep', value: '{"b":[2]}' }]);
});

test('every pack in the repository can be shown: each file or the pack as a whole has a source and a licence this app knows', () => {
	const packs = [...readdirSync(join(root, 'packs')).map((p) => `packs/${p}`), ...readdirSync(join(root, 'app/static/packs')).map((p) => `app/static/packs/${p}`)];
	for (const path of packs) {
		const pack = facts(`${path}/manifest.json`);
		expect(pack.name, path).not.toBe('');
		const sourced = pack.sources.length > 0 || pack.files.every((f) => f.sources.length > 0);
		expect(sourced, `${path}: no source`).toBe(true);
		const licences = [pack.licence, ...pack.files.map((f) => f.licence), ...pack.sources.map((s) => s.licence), ...pack.upstreams.values().map((s) => s.licence)].filter((l) => l !== null);
		expect(licences.length, path).toBeGreaterThan(0);
		for (const licence of licences) expect(() => describeLicence(licence)).not.toThrow();
	}
});

test('a part of a pack is its files or sources, and a file it does not have is an error', () => {
	const history = facts('packs/emissions-history/manifest.json');
	expect(narrow(history, { files: ['warming.csv'] }).files.map((f) => f.path)).toEqual(['warming.csv']);
	expect(() => narrow(history, { files: ['no.csv'] })).toThrow('no.csv is not in the pack emissions-history');
	// In CMIP6 a DOI covers every variable of an experiment, so the DOI alone does not tell them apart.
	const patterns = facts('app/static/packs/patterns/manifest.json');
	const { doi } = patterns.sources.find((x) => x.name === 'CanESM5, ssp585, pr')!;
	expect(narrow(patterns, { dois: [doi] }).sources.map((x) => x.name)).toEqual(['CanESM5, ssp585, tas', 'CanESM5, ssp585, pr']);
	expect(narrow(patterns, { dois: [doi], variables: ['tas'] }).sources.map((x) => x.name)).toEqual(['CanESM5, ssp585, tas']);
	// `source` and `sources` name the same address: one entry, with the licence of the fuller one.
	const [budgets] = facts('packs/ar6-budgets/manifest.json').files;
	expect(budgets!.sources.filter((s) => s.doi === '10.1017/9781009157896.001')).toMatchObject([{ licence: { licence: { spdx: 'LicenseRef-IPCC' } } }]);
});

test('an exported run has every digit and the sources of its packs', () => {
	const exact = { ...run, summary: [{ name: 'x', value: 0.1 + 0.2, unit: '°C' }] };
	const file = JSON.parse(exportRun(traceRun(exact, NO_ENTRIES, new Map([['scenarios', scenarios]]), null)));
	expect(file.run).toMatchObject({ id: 'run-1', summary: exact.summary, inputs: run.inputs, packs: run.packs });
	expect(file.about.packs[0].files[0].sources[0].doi).toBe('10.5281/zenodo.10566813');
});

test('an export keeps every restriction that a manifest states, of packs, files, sources and upstreams', () => {
	/** What the exported entry says, read as this app reads a manifest. */
	const same = (exported: LicenceEntry & { licence_label?: string }, licence: LicenceEntry | null, what: string) => {
		if (!licence) return expect(exported.licence, what).toBeNull();
		expect(describeLicence(exported), what).toEqual(describeLicence(licence));
		expect(exported.licence_label, what).toBe(describeLicence(licence).label);
	};
	const sources = (exported: LicenceEntry[], facts: SourceFact[], what: string) => {
		expect(exported).toHaveLength(facts.length);
		exported.forEach((s, i) => same(s, facts[i]!.licence, `${what}, source ${i}`));
	};
	let unresolved = 0;
	for (const name of readdirSync(join(root, 'packs'))) {
		const pack = facts(`packs/${name}/manifest.json`);
		const traced = traceRun({ ...run, scenario: null, packs: [{ name, sha256: pack.sha256 }] }, NO_ENTRIES, new Map([[name, pack]]), null);
		const [out] = JSON.parse(exportRun(traced)).about.packs;
		same(out, pack.licence, name);
		sources(out.sources, pack.sources, name);
		pack.files.forEach((f, i) => {
			same(out.files[i], f.licence, f.path);
			sources(out.files[i].sources, f.sources, f.path);
			for (const key of f.upstream) expect(out.upstreams, `${f.path}: ${key}`).toHaveProperty([key]);
			if (out.files[i].licence_status === 'unresolved') unresolved += 1;
		});
		for (const [key, upstream] of Object.entries(out.upstreams)) same(upstream as LicenceEntry, pack.upstreams.get(key)!.licence, key);
	}
	expect(unresolved).toBeGreaterThan(0);

	// No pack in the repository is read from a service with terms of its own today; one that is must say so too.
	const service = { ...scenarios, files: [{ ...scenarios.files[0]!, licence: { licence: 'CC-BY-4.0', service_terms: 'non-commercial' } }] };
	const [out] = JSON.parse(exportRun(traceRun(run, NO_ENTRIES, new Map([['scenarios', service]]), null))).about.packs;
	expect(out.files[0]).toMatchObject({ service_terms: 'non-commercial', licence_label: expect.stringContaining('non-commercial') });
});

test('a run that names the files it read of a pack leads to those alone, also if a later pack lacks one', () => {
	const history = facts('packs/emissions-history/manifest.json');
	const files = ['global.csv', 'gone.csv'];
	const trace = traceRun({ ...run, packs: [{ name: 'emissions-history', sha256: 'older', files }] }, NO_ENTRIES, new Map([['emissions-history', history]]), null);
	expect(trace.packs[0]!.facts!.files.map((f) => f.path)).toEqual(['global.csv']);
});

test('a run of the latitude model says how it differs from the published model it is filed under', () => {
	const ebm = { ...run, model: { crate: 'wdm-ebm', version: '0.1.0', sha256: 'x', name: 'budyko-ebm' }, scenario: null, inputs: {}, packs: [] };
	const trace = traceRun(ebm, NO_ENTRIES, new Map(), null);
	expect(trace.model.differs!.text).toContain('climlab 0.9.2');
	expect(JSON.parse(exportRun(trace)).about.differs).toEqual(trace.model.differs);
	expect(traceRun(run, NO_ENTRIES, new Map(), null).model.differs).toBeNull();
});
