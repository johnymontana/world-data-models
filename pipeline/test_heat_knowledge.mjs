// Synthetic pack metadata, existing CMIP6 source links and the repository validator.
//   node --test pipeline/test_heat_knowledge.mjs

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { entryPath, formatEntry } from '../knowledge/core/index.mjs';
import { addHeatKnowledge } from './heat_knowledge.mjs';
import { repoRoot } from './knowledge/tree.mjs';
import { check } from './knowledge/validate.mjs';

const MANIFEST = 'app/static/packs/heat-climatology/manifest.json';
const SOURCE = 'knowledge/entries/sources/era5-monthly-single-levels.json';
const HUMIDITY = 'knowledge/entries/variables/near-surface-relative-humidity.json';
const DATASET = 'knowledge/entries/datasets/heat-climatology.json';
const json = (root, name) => JSON.parse(readFileSync(join(root, name), 'utf8'));

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'heat-knowledge-'));
	t.after(() => rmSync(root, { recursive: true }));
	const write = (path, text) => {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	};
	const add = (entry) => write(entryPath(entry), formatEntry(entry));
	add({ format: 1, type: 'Variable', id: 'local-temperature-change', name: 'Temperature change' });
	add({ format: 1, type: 'ScenarioSet', id: 'ssp-rcp', name: 'SSPs', as_of: '2020-01-01' });
	add({ format: 1, type: 'Scenario', id: 'ssp585', name: 'SSP5-8.5', code: 'SSP5-8.5', in_set: 'ssp-rcp' });
	mkdirSync(join(root, dirname(DATASET)));
	const sources = [{ doi: '10.24381/cds.f17050d7', licence: 'CC-BY-4.0', version: 'monthly fixture' }];
	for (const experiment of ['historical', 'ssp585']) {
		const entry = json(repoRoot, `knowledge/entries/sources/gfdl-esm4-${experiment}.json`);
		add(entry);
		for (const variable of ['tas', 'hurs']) {
			sources.push({ model: 'GFDL-ESM4', member: 'r1i1p1f1', variable, experiment, doi: entry.doi.toUpperCase(), version: entry.version });
		}
		sources.push({ model: 'temperature-only', member: 'r1i1p1f1', variable: 'tas', experiment });
	}
	const pack = {
		kind: 'array', name: 'heat-climatology', synthetic: false, placeholder: false, licence: 'CC-BY-4.0',
		built: '2025-01-01', sources, period: { baseline: [1995, 2014], future: [2081, 2100], scenario: 'ssp585' },
		files: [{ file: 'test.zarr/zarr.json', licence: 'CC0-1.0' }]
	};
	return { root, pack, save: () => write(MANIFEST, JSON.stringify(pack)) };
}

test('the proposed entries pass validation, use the actual denominators and retain every file licence', (t) => {
	const { root, pack, save } = fixture(t);
	save();
	assert.deepEqual(addHeatKnowledge(root), [SOURCE, HUMIDITY, DATASET]);
	assert.deepEqual(check(root).problems, []);
	const dataset = json(root, DATASET);
	assert.equal(dataset.version, pack.sources[0].version);
	assert.deepEqual(dataset.licences, ['CC-BY-4.0', 'CC0-1.0']);
	assert.deepEqual(dataset.described_in, ['era5-monthly-single-levels', 'gfdl-esm4-historical', 'gfdl-esm4-ssp585']);
	assert.ok(dataset.provides.includes(json(root, HUMIDITY).id));
	assert.match(dataset.summary, /2 models for temperature and 1 for humidity/);
	assert.match(dataset.summary, /daily peaks/);
	assert.equal(json(root, SOURCE).as_of, pack.built);
	assert.equal(json(root, SOURCE).doi, pack.sources[0].doi);
	pack.sources.reverse();
	save();
	assert.deepEqual(addHeatKnowledge(root), []);
});

test('a pack version takes precedence over the source version', (t) => {
	const { root, pack, save } = fixture(t);
	pack.version = 'fixture-2';
	save();
	addHeatKnowledge(root);
	assert.equal(json(root, DATASET).version, pack.version);
	assert.equal(json(root, SOURCE).version, pack.sources[0].version);
});

test('an absent or incomplete pack, changed terms or a changed source stops before any write', (t) => {
	const { root, pack, save } = fixture(t);
	assert.throws(() => addHeatKnowledge(root), /completed heat pack/);
	const initial = structuredClone(pack);
	for (const [change, message] of [
		[(m) => { m.synthetic = true; }, /completed heat pack/],
		[(m) => { m.files = []; }, /completed heat pack/],
		[(m) => { m.period.future[1] = 2099; }, /periods/],
		[(m) => { m.sources[0].licence = 'NOASSERTION'; }, /ERA5 monthly/],
		[(m) => { m.sources[0].doi = '10.24381/cds.adbb2d47'; }, /ERA5 monthly/],
		[(m) => { m.sources[1].version = 'changed'; }, /gfdl-esm4-historical/],
		[(m) => { m.sources.splice(2, 1); }, /pair of hurs/],
		[(m) => { for (const run of m.sources.filter((s) => s.variable === 'hurs')) run.member = 'other'; }, /subset/],
		[(m) => { m.built = 'not a date'; }, /YYYY-MM-DD/]
	]) {
		Object.assign(pack, structuredClone(initial));
		change(pack);
		save();
		assert.throws(() => addHeatKnowledge(root), message);
		for (const path of [SOURCE, HUMIDITY, DATASET]) assert.equal(existsSync(join(root, path)), false);
	}
});

test('an existing hand-edited entry is preserved without leaving partial additions', (t) => {
	const { root, save } = fixture(t);
	save();
	writeFileSync(join(root, DATASET), 'earlier entry');
	assert.throws(() => addHeatKnowledge(root), /Review the existing entry/);
	assert.equal(readFileSync(join(root, DATASET), 'utf8'), 'earlier entry');
	assert.equal(existsSync(join(root, SOURCE)), false);
	assert.equal(existsSync(join(root, HUMIDITY)), false);
});
