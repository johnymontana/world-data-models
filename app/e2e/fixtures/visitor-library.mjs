// A visitor's library for the tests: three imports. The browser check writes them
// with the app's own import. The unit tests have one engine and no coordinator,
// and write the same rows with statements. Every title and value is invented.

import { createHash } from 'node:crypto';
import { entriesOf, readTree, repoRoot } from '../../../pipeline/knowledge/tree.mjs';
import { toLibraryRows } from '../../../knowledge/core/index.mjs';

/** The entries of the shared graph, from their files. */
export const sharedEntries = () => entriesOf(readTree(), repoRoot);

/** An entry that was in the shared graph when the library was written, and is not now. */
export const GONE = 'fixture-concept-since-removed';
const gone = { format: 1, type: 'Concept', id: GONE, name: 'Removed' };
/** Where a library claim cites a source of the shared graph. */
export const SHARED_SOURCE = 'hansen-2025-acceleration';

const source = (id, rest) => ({
	format: 1, type: 'Source', id, kind: 'preprint', title: `Invented paper: ${id}`, authors: ['A. Fixture'], year: 2026, doi: `10.1234/${id}`,
	peer_reviewed: 'no', licence: 'CC-BY-4.0', open_access: 'open', as_of: '2026-12-31', ...rest
});
const claim = (id, from, rest) => ({
	format: 1, type: 'Claim', id, statement: `Invented statement: ${id}.`, basis: 'single-study', status: 'current', as_of: '2026-12', verification: 'checked',
	supported_by: [{ source: from, locator: { section: 'Results', page: '7' }, evidence_basis: 'full-text' }], about: ['equilibrium-climate-sensitivity'], ...rest
});

const provenance = (source_id, rest) => ({
	source_id, imported_at: '2026-12-31T10:00:00.000Z', provider: 'openai', model: 'fixture-model', tool_version: '0.0.0-fixture',
	evidence_basis: 'full-text', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: true, ...rest
});

/** `[entries, provenance]`, as `library().import` takes them, in this order. Another provider checked the first. */
export const IMPORTS = [
	[
		[
			source('fixture-paper'),
			claim('fixture-sensitivity', 'fixture-paper', {
				quantity: { value: 9.5, ranges: [{ low: 9, high: 10, meaning: 'invented range' }], unit: '°C' },
				contrasts_with: ['ar6-ecs']
			}),
			claim('fixture-dangling', 'fixture-paper', {
				about: [GONE], verification: 'to-verify',
				supported_by: [{ source: 'fixture-paper', locator: { section: 'Abstract' }, evidence_basis: 'abstract' }]
			}),
			{ format: 1, type: 'Concept', id: 'fixture-concept', name: 'Invented concept', definition: 'Made up for a test.', described_in: ['fixture-paper'] },
			{ format: 1, type: 'OpenQuestion', id: 'fixture-question', question: 'Is this question invented?', about: ['equilibrium-climate-sensitivity', 'fixture-concept'] }
		],
		provenance('fixture-paper', { check_provider: 'anthropic', check_model: 'fixture-checker' })
	],
	[
		[source('fixture-later-paper'), claim('fixture-update', 'fixture-later-paper', { quantity: { value: 9.25, unit: '°C' }, updates: ['fixture-sensitivity'] })],
		provenance('fixture-later-paper')
	],
	[
		[claim('fixture-from-shared-source', SHARED_SOURCE, { about: ['aerosol-forcing'], statement: 'Invented statement about CO₂ uptake in W m⁻².' })],
		provenance(SHARED_SOURCE)
	]
];

/** What the library adds to the count of each type. */
export const LIBRARY_COUNTS = { Source: 2, Claim: 4, Concept: 1, OpenQuestion: 1 };

/** The reference entries of the site, `{ manifest, entries }` as text, from a time when the shared graph still had `GONE`. */
export function earlierReference(manifestText, entriesText) {
	const reference = JSON.parse(entriesText);
	const entries = JSON.stringify({ ...reference, entries: [...reference.entries, gone] });
	const manifest = JSON.parse(manifestText);
	manifest.files = [{ path: 'entries.json', bytes: Buffer.byteLength(entries), sha256: createHash('sha256').update(entries).digest('hex') }];
	return { manifest: JSON.stringify(manifest), entries };
}

/** `[{ cypher, params }]`, to run in order in an empty store. */
export function libraryStatements() {
	const reference = [...sharedEntries(), gone];
	const library = [];
	const statements = [];
	for (const [entries, record] of IMPORTS) {
		const { nodes, relationships, statuses } = toLibraryRows(entries, record, { reference, library });
		for (const [label, rows] of Object.entries(nodes)) statements.push({ cypher: `UNWIND $rows AS row MERGE (n:${label} {key: row.key}) SET n = row`, params: { rows } });
		for (const { from, type, to, rows } of relationships) {
			statements.push({ cypher: `UNWIND $rows AS row MATCH (a:${from} {key: row.a}) MATCH (b:${to} {key: row.b}) CREATE (a)-[r:${type}]->(b) SET r = row.p`, params: { rows } });
		}
		if (statuses.length > 0) statements.push({ cypher: 'UNWIND $rows AS row MATCH (c:Claim {key: row.key}) SET c.status = row.status', params: { rows: statuses } });
		library.push(...entries);
	}
	return statements;
}
