// The local library: what a user imports in their own browser. It is a separate
// writable store named `library`. Nothing here writes to a store; these are the
// rows to write. The contract is in docs/features/knowledge-format.md.

import { formatEntry } from './entries.mjs';
import { toGraph } from './graph.mjs';
import { basisLabel, claimEvidenceBasis, sourceLabel } from './labels.mjs';
import { EVIDENCE_BASES } from './schema.mjs';
import { textProblem } from './text.mjs';

export const LIBRARY_STORE = 'library';
export const LIBRARY_ORIGIN = 'local-import';
export const LIBRARY_LABEL = 'Imported by you, not reviewed by the project';
export const PROVIDERS = ['anthropic', 'openai'];
/** What the independent check of an entry against its source text found. */
export const CHECK_RESULTS = ['passed', 'failed', 'not-run'];

/** What is wrong with a provenance record: a list of messages, empty if nothing is. */
export function provenanceProblems(provenance) {
	const problems = [];
	const need = (ok, message) => ok || problems.push(message);
	const p = provenance ?? {};
	const isText = (value, max) => textProblem(value, max) === null;
	need(typeof p.imported_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(p.imported_at) && !Number.isNaN(Date.parse(p.imported_at)), 'imported_at must be a UTC time, as Date.toISOString() gives');
	need(PROVIDERS.includes(p.provider), `provider must be one of: ${PROVIDERS.join(', ')}`);
	need(isText(p.model, 100), 'model must be the id of the model that was called');
	need(isText(p.tool_version, 60), 'tool_version must be the version of the import tool');
	need(EVIDENCE_BASES.includes(p.evidence_basis), `evidence_basis must be one of: ${EVIDENCE_BASES.join(', ')}`);
	need(/^[0-9a-f]{64}$/.test(p.text_sha256 ?? ''), 'text_sha256 must be the SHA-256 of the text that was used, in hex');
	need(CHECK_RESULTS.includes(p.check_result), `check_result must be one of: ${CHECK_RESULTS.join(', ')}`);
	need(typeof p.user_confirmed === 'boolean', 'user_confirmed must be true or false');
	return problems;
}

/** "Imported by you, not reviewed by the project · Preprint, not peer reviewed". */
export function libraryLabel(entry, lookup = () => undefined) {
	const parts = [LIBRARY_LABEL];
	if (entry.type === 'Source') parts.push(sourceLabel(entry));
	if (entry.type === 'Claim') {
		parts.push(basisLabel(entry));
		const sources = entry.supported_by.map((support) => lookup(support.source)).filter(Boolean);
		parts.push(...new Set(sources.map(sourceLabel)));
	}
	return parts.join(' · ');
}

/**
 * Validated entries plus provenance, as rows for the `library` store.
 *
 * Node rows have the kinds and properties of the shared pack, and on top:
 * the provenance fields, `label`, `entry_json` (the entry in the source format,
 * so that an export loses nothing) and, for every link to an entry of the shared
 * graph, a list of target ids named after the relationship: `ref_about`,
 * `ref_supported_by`, `ref_supports` and so on.
 *
 * @param entries     valid entries (run `validateEntries` with `reference` first)
 * @param provenance  the record shared by the whole import
 * @param options     reference: entries of the shared graph;
 *                    each: {id: {check_result?, user_confirmed?, evidence_basis?}}
 *                      where one entry differs from the rest
 */
export function toLibraryRows(entries, provenance, { reference = [], each = {} } = {}) {
	const shared = new Set(reference.map((entry) => entry.id));
	const clash = entries.find((entry) => shared.has(entry.id));
	if (clash) throw new Error(`${clash.id} is the id of an entry in the shared graph; a local entry needs an id of its own`);
	const graph = toGraph(entries, { reference });
	const index = new Map([...reference, ...entries].map((entry) => [entry.id, entry]));
	const references = new Map();
	for (const link of graph.external) {
		const own = references.get(link.a) ?? {};
		const name = `ref_${link.type.toLowerCase()}`;
		own[name] = [...(own[name] ?? []), link.b];
		references.set(link.a, own);
	}
	const nodes = Object.fromEntries(
		Object.entries(graph.nodes).map(([label, rows]) => [
			label,
			rows.map((row) => {
				const entry = index.get(row.key);
				// A claim states its own evidence; anything else has that of the import.
				const record = { ...provenance, ...(entry.type === 'Claim' && { evidence_basis: claimEvidenceBasis(entry) }), ...each[row.key] };
				const problems = provenanceProblems(record);
				if (problems.length > 0) throw new Error(`${row.key}: ${problems.join('; ')}`);
				return {
					...row,
					label: libraryLabel(entry, (id) => index.get(id)),
					origin: LIBRARY_ORIGIN,
					imported_at: record.imported_at,
					provider: record.provider,
					model: record.model,
					tool_version: record.tool_version,
					evidence_basis: record.evidence_basis,
					text_sha256: record.text_sha256,
					check_result: record.check_result,
					user_confirmed: record.user_confirmed,
					entry_json: formatEntry(entry),
					...references.get(row.key)
				};
			})
		])
	);
	return { nodes, relationships: graph.relationships };
}
