// A visitor's library for the tests: three imports, made into rows by the
// function the importers use, and the statements that write them as the contract
// in docs/features/knowledge-format.md says. Every title and value is invented.

import { entriesOf, readTree, repoRoot } from '../../../pipeline/knowledge/tree.mjs';
import { toLibraryRows } from '../../../knowledge/core/index.mjs';

/** The entries of the shared graph, from their files. */
export const sharedEntries = () => entriesOf(readTree(), repoRoot);

/** An entry that was in the shared graph when the library was written, and is not now. */
export const GONE = 'fixture-concept-since-removed';
/** Where a library claim cites a source of the shared graph. */
export const SHARED_SOURCE = 'hansen-2025-acceleration';

const source = (id, rest) => ({
	format: 1, type: 'Source', id, kind: 'preprint', title: `Invented paper: ${id}`, authors: ['A. Fixture'], year: 2026, doi: `10.1234/${id}`,
	peer_reviewed: 'no', licence: 'CC-BY-4.0', open_access: 'open', as_of: '2027-01-01', ...rest
});
const claim = (id, from, rest) => ({
	format: 1, type: 'Claim', id, statement: `Invented statement: ${id}.`, basis: 'single-study', status: 'current', as_of: '2026-12', verification: 'checked',
	supported_by: [{ source: from, locator: { section: 'Results', page: '7' }, evidence_basis: 'full-text' }], about: ['equilibrium-climate-sensitivity'], ...rest
});

const IMPORTS = [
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
	[source('fixture-later-paper'), claim('fixture-update', 'fixture-later-paper', { quantity: { value: 9.25, unit: '°C' }, updates: ['fixture-sensitivity'] })],
	[claim('fixture-from-shared-source', SHARED_SOURCE, { about: ['aerosol-forcing'], statement: 'Invented statement about CO₂ uptake in W m⁻².' })]
];

/** What the library adds to the count of each type. */
export const LIBRARY_COUNTS = { Source: 2, Claim: 4, Concept: 1, OpenQuestion: 1 };

/** `[{ cypher, params }]`, to run in order in an empty store. */
export function libraryStatements() {
	const reference = [...sharedEntries(), { format: 1, type: 'Concept', id: GONE, name: 'Removed' }];
	const library = [];
	const statements = [];
	for (const entries of IMPORTS) {
		const provenance = {
			source_id: entries[0].type === 'Source' ? entries[0].id : SHARED_SOURCE, imported_at: '2027-01-02T10:00:00.000Z', provider: 'openai', model: 'fixture-model',
			tool_version: '0.0.0-fixture', evidence_basis: 'full-text', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: true
		};
		const { nodes, relationships, statuses } = toLibraryRows(entries, provenance, { reference, library });
		for (const [label, rows] of Object.entries(nodes)) statements.push({ cypher: `UNWIND $rows AS row MERGE (n:${label} {key: row.key}) SET n = row`, params: { rows } });
		for (const { from, type, to, rows } of relationships) {
			statements.push({ cypher: `UNWIND $rows AS row MATCH (a:${from} {key: row.a}) MATCH (b:${to} {key: row.b}) CREATE (a)-[r:${type}]->(b) SET r = row.p`, params: { rows } });
		}
		if (statuses.length > 0) statements.push({ cypher: 'UNWIND $rows AS row MATCH (c:Claim {key: row.key}) SET c.status = row.status', params: { rows: statuses } });
		library.push(...entries);
	}
	return statements;
}
