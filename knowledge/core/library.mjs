// The local library: what a user imports in their own browser. It is a separate
// writable store named `library`. Nothing here writes to a store; these are the
// rows to write. The contract is in docs/features/knowledge-format.md.

import { formatEntry } from './entries.mjs';
import { shownStatus, toGraph, updatedClaims } from './graph.mjs';
import { basisLabel, byId, claimEvidenceBasis, sourceLabel } from './labels.mjs';
import { EVIDENCE_BASES, ID_PATTERN } from './schema.mjs';
import { textProblem } from './text.mjs';
import { validateEntries } from './validate.mjs';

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
	need(ID_PATTERN.test(p.source_id ?? ''), 'source_id must be the id of the source whose text was read');
	need(PROVIDERS.includes(p.provider), `provider must be one of: ${PROVIDERS.join(', ')}`);
	need(isText(p.model, 100), 'model must be the id of the model that was called');
	// Both are absent when no claim passed another provider's check. One provider
	// did both steps, nothing was checked, or the other provider rejected every claim.
	need(p.check_provider === undefined || PROVIDERS.includes(p.check_provider), `check_provider must be left out or one of: ${PROVIDERS.join(', ')}`);
	need(p.check_provider === undefined || p.check_provider !== p.provider, 'check_provider must differ from provider');
	need(p.check_model === undefined || isText(p.check_model, 100), 'check_model must be left out or the id of the model that checked');
	need((p.check_provider === undefined) === (p.check_model === undefined), 'check_provider and check_model must be given together');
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
 * One import plus its provenance, as rows for the `library` store. Throws if the
 * entries break a rule: nothing that was not checked gets rows.
 *
 * Node rows have the kinds and properties of the shared pack, and on top:
 * the provenance fields, `label`, `entry_json` (the entry in the source format,
 * so that an export loses nothing) and, for every link to an entry of the shared
 * graph, a list of target ids named after the relationship: `ref_about`,
 * `ref_supported_by`, `ref_supports` and so on. A link to an entry that is
 * already in the library is a relationship, as between two new entries.
 *
 * @param entries     the entries of one import
 * @param provenance  the record shared by the whole import
 * @param options     reference: entries of the shared graph;
 *                    library: every entry already in the store, [] if it is empty;
 *                    replaces: ids of those whose `source_id` is the source of
 *                      this import, when a paper is imported again;
 *                    each: {id: {check_result?, user_confirmed?, evidence_basis?}}
 *                      where one entry differs from the rest
 * @returns {nodes, relationships, statuses, remove}. `statuses` is the status to
 *          show, from now on, for every other claim in the library: a new claim
 *          may supersede one. `remove` lists the replaced ids that do not come back.
 */
export function toLibraryRows(entries, provenance, { reference, library, replaces = [], each = {} } = {}) {
	if (!Array.isArray(reference) || !Array.isArray(library)) throw new Error('`reference` and `library` are required, so that a clash with what exists cannot go unnoticed');
	const wrong = provenanceProblems(provenance);
	if (wrong.length > 0) throw new Error(wrong.join('; '));
	const broken = validateEntries(entries.map((entry) => ({ entry })), { reference, local: { source: provenance.source_id, library, replaces } });
	if (broken.length > 0) throw new Error(broken.map(({ rule, id, field, message }) => `${id}: ${field} ${message} [${rule}]`).join('; '));
	const kept = library.filter((entry) => !replaces.includes(entry.id));
	const graph = toGraph(entries, { reference, stored: kept });
	const index = new Map([...reference, ...kept, ...entries].map((entry) => [entry.id, entry]));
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
					source_id: record.source_id,
					imported_at: record.imported_at,
					provider: record.provider,
					model: record.model,
					...(record.check_provider !== undefined && { check_provider: record.check_provider, check_model: record.check_model }),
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
	const updated = updatedClaims([...kept, ...entries]);
	const statuses = byId(kept.filter((entry) => entry.type === 'Claim')).map((claim) => ({ key: claim.id, status: shownStatus(claim, updated) }));
	return { nodes, relationships: graph.relationships, statuses, remove: replaces.filter((id) => !entries.some((entry) => entry.id === id)) };
}
