// Run with Node 22.17+ from the root. Offline and deterministic.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { model, variables } from './model.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const tables = JSON.parse(read('tables.json'));
const key = (name) => model.key + '/' + name;
const sha = (value) => createHash('sha256').update(value).digest('hex');
const destination = new URL('../../app/static/packs/systems-world3/', import.meta.url);
const revision = '7315afe159dc23e2af5482c215669b2572545068';

export function records() {
	return [...variables, ...tables.map((t) => ({ ...t, kind: 'table', lever: false, initial: '', equation: '' }))]
		.map((v) => ({ key: key(v.name), ...v }));
}

export function build(rows = records()) {
	const files = new Map();
	const parts = [];
	const counts = { stock: 0, flow: 0, auxiliary: 0, constant: 0, table: 0 };
	const names = new Set();
	const edges = { PART_OF: [], INFLUENCES: [], FILLS: [], DRAINS: [] };
	for (const v of rows) {
		for (const prop of ['name', 'unit', 'sector', 'locator', 'label', 'description']) {
			if (!v[prop]?.trim()) throw new Error(`${v.name} lacks ${prop}`);
		}
		if (!Object.hasOwn(counts, v.kind) || v.key !== key(v.name) || names.has(v.name)) {
			throw new Error(`Invalid or duplicate variable ${v.name}`);
		}
		names.add(v.name);
		counts[v.kind]++;
	}
	for (const v of rows) {
		edges.PART_OF.push({ a: v.key, b: model.key, p: {} });
		const text = v.equation + ' ' + v.initial;
		const inputs = new Set(text.match(/\b[a-z][a-z0-9_]*\b/g));
		for (const name of inputs) {
			if (['switch', 'min', 'max', 'lookup'].includes(name)) continue;
			if (!names.has(name)) throw new Error(`${v.name}: unknown input ${name}`);
			edges.INFLUENCES.push({ a: key(name), b: v.key, p: {} });
		}
		if (v.kind === 'stock') {
			// A stock equation is a sum of signed flows. Check it against
			// these edges again with the independent expression compiler.
			for (const [, sign, flow] of v.equation.matchAll(/([+-]?)\s*([a-z][a-z0-9_]*)/g)) {
				edges[sign === '-' ? 'DRAINS' : 'FILLS'].push({ a: key(flow), b: v.key, p: {} });
			}
		}
	}

	function part(id, schema, rows) {
		const value = rows.map((row) => JSON.stringify(row) + '\n').join('');
		const file = id + '.jsonl';
		parts.push({ id, ...schema, file, count: rows.length, bytes: Buffer.byteLength(value), sha256: sha(value) });
		files.set(file, value);
	}
	part('nodes.SystemModel', { kind: 'node', label: 'SystemModel', key: 'key' }, [model]);
	part('nodes.SystemVariable', { kind: 'node', label: 'SystemVariable', key: 'key' }, rows);
	for (const [type, links] of Object.entries(edges)) {
		const to = type === 'PART_OF' ? 'SystemModel' : 'SystemVariable';
		part(`rels.SystemVariable.${type}.${to}`, { kind: 'rel', from: 'SystemVariable', type, to }, links);
	}

	const manifest = {
		format: 1, name: 'systems-world3', title: 'World3 (1974)', version: '1.0.0',
		description: 'Dynamics of Growth in a Finite World (1974). PyWorld3 1.1 documents that the first printings of The Limits to Growth (1972) used an earlier model with slightly different numerical parameters and some missing dynamical phenomena. World3-03 is a later revision.',
		placeholder: false, built: '2027-01-02', licence: 'MIT',
		sources: [{
			name: 'WorldDynamics.jl 1.0.0, World3 historicalrun',
			url: 'https://github.com/worlddynamics/WorldDynamics.jl/tree/' + revision,
			revision, retrieved: '2027-01-01', licence: 'MIT', attribution: read('LICENSE')
		}, {
			name: 'PyWorld3 1.1, World3 class documentation and offline validation',
			url: 'https://pypi.org/project/pyworld3/1.1/', licence: 'CECILL-2.1',
			revision: '1.1', retrieved: '2027-01-01',
			attribution: 'PyWorld3 contributors. Reference runs only. No software or table file included.'
		}],
		counts, nodes: rows.length + 1, relationships: Object.values(edges).flat().length,
		bytes: parts.reduce((total, part) => total + part.bytes, 0),
		sha256: sha(parts.map((part) => part.file + ':' + part.sha256).join('\n')), parts
	};
	files.set('manifest.json', JSON.stringify(manifest, null, '\t') + '\n');
	return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const check = process.argv.includes('--check');
	if (!check) mkdirSync(destination, { recursive: true });
	for (const [name, text] of build()) {
		const file = new URL(name, destination);
		if (!check) writeFileSync(file, text);
		else if (readFileSync(file, 'utf8') !== text) throw new Error(`${name} is stale`);
	}
	console.log(`World3: ${records().length} variables, pack ${check ? 'checked' : 'written'}`);
}
