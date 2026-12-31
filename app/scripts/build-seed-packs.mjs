// Builds the two placeholder seed packs under static/packs/ from the sources in
// seed/. Run with `npm run packs`. The output is committed, so the app builds
// without this step; rerun it after editing a seed source.
//
// Pack format 1 (see src/lib/runtime/pack.ts for the reader):
//   manifest.json            name, sources, licence, build date, parts, sha256
//   nodes.<Label>.jsonl      one node per line: its property map, `key` included
//   rels.<From>.<TYPE>.<To>.jsonl   one relationship per line: {a, b, p}
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, 'static', 'packs');
// A fixed date keeps rebuilds byte-identical unless a source changes.
const BUILT = process.env.PACK_BUILD_DATE ?? '2026-12-31';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** @param {{name: string, nodes: Record<string, object[]>, relationships: {type: string, from: string, to: string, rows: {a: string, b: string, p?: object}[]}[]}} graph */
function writePack(meta, graph) {
	const dir = join(outRoot, meta.name);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const parts = [];
	const put = (file, rows) => {
		const text = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
		writeFileSync(join(dir, file), text);
		return { file, count: rows.length, bytes: Buffer.byteLength(text), sha256: sha256(text) };
	};
	for (const [label, rows] of Object.entries(graph.nodes)) {
		const keys = new Set(rows.map((row) => row.key));
		if (keys.size !== rows.length || keys.has(undefined)) throw new Error(`${label}: keys must be present and unique`);
		parts.push({ id: `n:${label}`, kind: 'node', label, key: 'key', ...put(`nodes.${label}.jsonl`, rows) });
	}
	for (const rel of graph.relationships) {
		const from = new Set(graph.nodes[rel.from].map((row) => row.key));
		const to = new Set(graph.nodes[rel.to].map((row) => row.key));
		for (const row of rel.rows) {
			if (!from.has(row.a) || !to.has(row.b)) throw new Error(`${rel.type}: dangling ${row.a} -> ${row.b}`);
		}
		parts.push({
			id: `r:${rel.from}-${rel.type}-${rel.to}`,
			kind: 'rel',
			type: rel.type,
			from: rel.from,
			to: rel.to,
			...put(`rels.${rel.from}.${rel.type}.${rel.to}.jsonl`, rel.rows)
		});
	}
	const manifest = {
		format: 1,
		name: meta.name,
		title: meta.title,
		description: meta.description,
		placeholder: meta.placeholder === true,
		built: BUILT,
		licence: meta.licence,
		sources: meta.sources,
		nodes: parts.filter((p) => p.kind === 'node').reduce((n, p) => n + p.count, 0),
		relationships: parts.filter((p) => p.kind === 'rel').reduce((n, p) => n + p.count, 0),
		bytes: parts.reduce((n, p) => n + p.bytes, 0),
		// The pack's identity: a hash over its parts' hashes, in order.
		sha256: sha256(parts.map((p) => `${p.file}:${p.sha256}`).join('\n')),
		parts
	};
	writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, '\t') + '\n');
	console.log(`${meta.name}: ${manifest.nodes} nodes, ${manifest.relationships} relationships, ${manifest.bytes} bytes`);
}

function knowledge() {
	const src = JSON.parse(readFileSync(join(root, 'seed', 'knowledge.json'), 'utf8'));
	writePack(src, {
		nodes: src.nodes,
		relationships: src.relationships.map((rel) => ({ ...rel, rows: rel.rows.map(([a, b]) => ({ a, b, p: {} })) }))
	});
}

function atlas() {
	const meta = JSON.parse(readFileSync(join(root, 'seed', 'atlas', 'meta.json'), 'utf8'));
	const csv = readFileSync(join(root, 'seed', 'atlas', 'IPCC-WGI-reference-regions-v4_coordinates.csv'), 'utf8');
	// Columns: group, surface, name, acronym, then `lon|lat` vertices. Four
	// regions cross the antimeridian and come as two rows, the second marked `*`.
	const regions = new Map();
	for (const line of csv.trim().split(/\r?\n/).slice(1)) {
		const [group, surface, name, rawAcronym, ...cells] = line.split(',');
		const acronym = rawAcronym.replace('*', '');
		const ring = cells.filter((c) => c.includes('|')).map((c) => c.split('|').map(Number));
		ring.push(ring[0]);
		const region = regions.get(acronym) ?? { group, surface, name, acronym, rings: [] };
		region.rings.push(ring);
		regions.set(acronym, region);
	}
	const wkt = (rings) => {
		const body = rings.map((ring) => `((${ring.map(([x, y]) => `${x} ${y}`).join(', ')}))`);
		return body.length === 1 ? `POLYGON ${body[0]}` : `MULTIPOLYGON (${body.join(', ')})`;
	};
	const groups = [...new Set([...regions.values()].map((r) => r.group))];
	const title = (s) => s.split('-').map((w) => w[0] + w.slice(1).toLowerCase()).join('-');
	writePack(meta, {
		nodes: {
			RegionGroup: groups.map((g) => ({ key: g, name: title(g) })),
			Region: [...regions.values()].map((r) => ({
				key: r.acronym,
				acronym: r.acronym,
				name: r.name,
				surface: r.surface,
				scheme: 'IPCC-WGI-reference-regions-v4',
				// Corner vertices as published (EPSG:4326), not densified.
				geom: wkt(r.rings)
			}))
		},
		relationships: [
			{
				type: 'IN_GROUP',
				from: 'Region',
				to: 'RegionGroup',
				rows: [...regions.values()].map((r) => ({ a: r.acronym, b: r.group, p: {} }))
			}
		]
	});
}

knowledge();
atlas();
