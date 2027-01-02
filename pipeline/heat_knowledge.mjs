// After building and checking the heat pack, before rebuilding the knowledge bundle:
//   node pipeline/heat_knowledge.mjs
// The source catalogue gives 2019-04-18 as the publication date. The manifest
// records the release actually read, the build date and each contributing run.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { entryPath, formatEntry, manifestFacts, readFiles, validateEntries } from '../knowledge/core/index.mjs';
import { readManifests, readTree, repoRoot, runMain } from './knowledge/tree.mjs';

const MANIFEST = 'app/static/packs/heat-climatology/manifest.json';
const ERA5 = '10.24381/cds.f17050d7';
const EXAMPLES = ['gfdl-esm4-historical', 'gfdl-esm4-ssp585'];

// Count model pairs separately for temperature and humidity. A model can be
// absent from the humidity mean. The manifest gives the reasons for omissions.
function modelPairs(sources, variable) {
	const runs = sources.filter((s) => s.variable === variable);
	const models = new Set(runs.map((s) => s.model));
	for (const model of models) {
		const pair = runs.filter((s) => s.model === model);
		if (!model || pair.length !== 2 || !pair[0].member || pair[0].member !== pair[1].member ||
			!['historical', 'ssp585'].every((name) => pair.some((s) => s.experiment === name))) {
			throw new Error(`Expected a pair of ${variable} runs for ${model}`);
		}
	}
	return new Map(runs.map((s) => [s.model, s.member]));
}

function entriesFor(pack, entries) {
	if (pack?.kind !== 'array' || pack.name !== 'heat-climatology' || pack.placeholder !== false ||
		pack.synthetic !== false || !pack.files?.length || !Array.isArray(pack.sources)) {
		throw new Error(`Expected a completed heat pack at ${MANIFEST}`);
	}
	const { period, sources } = pack;
	if (period?.scenario !== 'ssp585' || period.baseline?.join() !== '1995,2014' || period.future?.join() !== '2081,2100') {
		throw new Error('The heat pack periods or scenario have changed');
	}
	const era = sources.find((s) => s.doi?.toLowerCase() === ERA5);
	if (!era?.version || era.licence !== 'CC-BY-4.0') throw new Error('Missing or changed ERA5 monthly source');
	const temperature = modelPairs(sources, 'tas');
	const humidity = modelPairs(sources, 'hurs');
	if (!temperature.size || !humidity.size || [...humidity].some(([model, member]) => temperature.get(model) !== member)) {
		throw new Error('Expected humidity runs from a nonempty subset of the temperature models');
	}
	for (const id of EXAMPLES) {
		const ref = entries.find(({ entry }) => entry?.id === id)?.entry;
		if (!ref?.doi || !sources.some((s) => s.variable === 'tas' && s.model === 'GFDL-ESM4' &&
			id === `gfdl-esm4-${s.experiment}` && s.doi?.toLowerCase() === ref.doi && s.version === ref.version)) {
			throw new Error(`The source ${id} does not match the heat pack`);
		}
	}

	const monthly = {
		format: 1, type: 'Source', id: 'era5-monthly-single-levels', kind: 'dataset',
		title: 'ERA5 monthly averaged data on single levels from 1940 to present',
		authors: ['Copernicus Climate Change Service'], year: 2019,
		container: 'Copernicus Climate Change Service (C3S) Climate Data Store (CDS)', doi: ERA5, version: era.version,
		peer_reviewed: 'unknown', licence: era.licence, licence_url: 'https://creativecommons.org/licenses/by/4.0/',
		open_access: 'open', as_of: pack.built
	};
	const relativeHumidity = {
		format: 1, type: 'Variable', id: 'near-surface-relative-humidity',
		name: 'Near-surface relative humidity', aliases: ['hurs'], unit: '%',
		definition: 'The ratio of water vapour pressure to saturation vapour pressure at the air temperature, expressed as a percentage. The ERA5 baseline estimates this ratio over liquid water from monthly mean air temperature and dew point at two metres.',
		described_in: [monthly.id]
	};
	const dataset = {
		format: 1, type: 'Dataset', id: 'heat-climatology',
		name: 'Monthly temperature and relative humidity for heat stress',
		summary: 'The 1995–2014 baseline uses ERA5 reanalysis. Relative humidity is estimated for each month before averaging across years. ' +
			'Each CMIP6 model’s monthly change to 2081–2100 under the SSP5-8.5 stress test is divided by its annual global warming. ' +
			`The mean and sign agreement use ${temperature.size} models for temperature and ${humidity.size} for humidity, one member per model. ` +
			'Temperature changes account for differences in month lengths. Humidity changes are in percentage points per degree. The manifest lists the runs. Monthly means hide daily peaks and the coincidence of heat and humidity within a day.',
		manifest: MANIFEST, version: pack.version ?? era.version, licences: manifestFacts(pack).licences,
		provides: ['local-temperature-change', relativeHumidity.id, 'ssp585'],
		described_in: [monthly.id, ...EXAMPLES]
	};
	return [monthly, relativeHumidity, dataset];
}

// Validate the whole proposed graph before creating the first file. A repeat
// with the same inputs is a no-op. Never replace an unrelated or edited entry.
export function addHeatKnowledge(root = repoRoot) {
	const { entries, retired } = readTree(root);
	const manifests = readManifests([...entries, { entry: { type: 'Dataset', manifest: MANIFEST } }], root);
	const additions = [];
	for (const entry of entriesFor(manifests.get(MANIFEST), entries)) {
		const path = entryPath(entry);
		const text = formatEntry(entry);
		const existing = entries.find((item) => item.path === path);
		if (!existing) additions.push({ path, text });
		else if (existing.text !== text) throw new Error(`Review the existing entry before replacing ${path}`);
	}
	const today = new Date().toISOString().slice(0, 10);
	const problems = validateEntries([...entries, ...readFiles(additions)], { manifests, retired, today });
	if (problems.length) throw new Error(problems.map((p) => `${p.path} ${p.field} ${p.message}`).join('\n'));
	for (const { path, text } of additions) writeFileSync(join(root, path), text, { flag: 'wx' });
	return additions.map(({ path }) => path);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	await runMain(() => {
		for (const path of addHeatKnowledge()) console.log(path);
		return 0;
	});
}
