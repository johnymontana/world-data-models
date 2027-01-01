// Pack format 1 (app/src/lib/runtime/pack.ts): one JSON Lines part per node
// label and per (from, type, to), and a manifest with a SHA-256 per part.

import { doiUrl } from './doi.mjs';
import { toGraph } from './graph.mjs';
import { byId } from './labels.mjs';
import { compareText } from './text.mjs';

const utf8 = new TextEncoder();

/** SHA-256 of text (as UTF-8) or bytes, in hex. */
export async function sha256Hex(data) {
	const digest = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? utf8.encode(data) : data);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** What the manifest says about the pack as a whole. */
export const PACK_META = {
	name: 'knowledge',
	title: 'Knowledge graph',
	licence: 'CC-BY-4.0'
};

function description(entries, placeholders) {
	const base =
		'Claims, sources, concepts, models, scenarios, datasets, open questions and the experiments that address them, built from knowledge/entries/ by pipeline/knowledge/build.mjs. ' +
		'Statements are in the project\'s own words; each claim names its source and the place in it. The graph is a first set of entries and not yet a full account of the field.';
	return placeholders.length === 0 ? base : `${base} Entries still waiting for a source are marked as placeholders: ${placeholders.join(', ')}.`;
}

/** How many authors an attribution names before "et al."; the Source node has all of them. */
const NAMED_AUTHORS = 10;

/** Who made a source and where it is, as one line: authors, year, title, container, version, address. */
export function attribution(source) {
	const names = source.authors.length > NAMED_AUTHORS ? [...source.authors.slice(0, NAMED_AUTHORS), 'et al.'] : source.authors;
	const parts = [`${names.join(', ')} (${source.year})`, source.title, source.container, source.version && `Version ${source.version}`, source.doi ? doiUrl(source.doi) : source.url];
	return parts.filter(Boolean).map((part) => part.replace(/\.$/, '')).join('. ');
}

/**
 * The pack's files: [{file, text}], the manifest last. The same entries always
 * give the same bytes: `built` is the newest date a source was checked, not the
 * time of the build.
 */
export async function buildPack(entries, meta = PACK_META) {
	const graph = toGraph(entries);
	const sources = byId(entries.filter((entry) => entry.type === 'Source'));
	if (sources.length === 0) throw new Error('a pack needs at least one source');
	const files = [];
	const parts = [];
	const put = async (part, file, rows) => {
		const text = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
		files.push({ file, text });
		parts.push({ ...part, file, count: rows.length, bytes: utf8.encode(text).length, sha256: await sha256Hex(text) });
	};
	for (const [label, rows] of Object.entries(graph.nodes)) {
		await put({ id: `n:${label}`, kind: 'node', label, key: 'key' }, `nodes.${label}.jsonl`, rows);
	}
	for (const { from, type, to, rows } of graph.relationships) {
		await put({ id: `r:${from}-${type}-${to}`, kind: 'rel', type, from, to }, `rels.${from}.${type}.${to}.jsonl`, rows);
	}
	const sum = (kind, field) => parts.filter((part) => !kind || part.kind === kind).reduce((total, part) => total + part[field], 0);
	const placeholders = byId(entries.filter((entry) => entry.placeholder)).map((entry) => entry.id);
	const manifest = {
		format: 1,
		name: meta.name,
		title: meta.title,
		description: description(entries, placeholders),
		placeholder: placeholders.length > 0,
		placeholder_entries: placeholders,
		built: sources.map((source) => source.as_of).sort(compareText).at(-1),
		licence: meta.licence,
		// The licence of each source is that of the source itself. The pack holds
		// facts and references from it, not its text.
		sources: sources.map((source) => ({
			name: source.title,
			url: source.url ?? doiUrl(source.doi),
			...(source.doi && { doi: source.doi }),
			licence: source.licence,
			...(source.licence_url && { licence_url: source.licence_url }),
			attribution: attribution(source),
			...(source.version && { revision: source.version }),
			retrieved: source.as_of
		})),
		nodes: sum('node', 'count'),
		relationships: sum('rel', 'count'),
		bytes: sum(null, 'bytes'),
		// The pack's identity: a hash over its parts' hashes, in order.
		sha256: await sha256Hex(parts.map((part) => `${part.file}:${part.sha256}`).join('\n')),
		parts
	};
	files.push({ file: 'manifest.json', text: JSON.stringify(manifest, null, '\t') + '\n' });
	return { files, manifest };
}
