// From entries to the rows of a graph: nodes by label, relationships by
// (from, type, to). The same rows go into the shared pack and, with provenance
// added, into a user's local library.

import { TYPES, linksOf } from './schema.mjs';
import { doiUrl } from './doi.mjs';
import { canonicalEntry } from './entries.mjs';
import { byId, basisLabel, claimEvidenceBasis, entryTitle, locatorText, quantityContext, quantityText, sourceLabel } from './labels.mjs';
import { compareText } from './text.mjs';

/** Claims that some other claim updates, whatever their own file says. */
export function updatedClaims(entries) {
	const updated = new Map();
	for (const entry of byId(entries)) {
		if (entry.type !== 'Claim') continue;
		for (const id of entry.updates ?? []) updated.set(id, [...(updated.get(id) ?? []), entry.id]);
	}
	return updated;
}

/**
 * The status shown. A claim that another one updates is superseded from the
 * moment the update exists, so that adding a file is enough and the older
 * claim's file need not change in the same pull request.
 */
export const shownStatus = (claim, updated) => (updated.has(claim.id) ? 'superseded' : claim.status);

// A property value must be a scalar or a list of scalars in Relate, so nested
// fields are spelled out as flat properties.
function claimProperties(claim, updated) {
	const { quantity } = claim;
	const first = quantity?.ranges?.[0];
	return {
		statement: claim.statement,
		basis: claim.basis,
		basis_label: basisLabel(claim),
		status: shownStatus(claim, updated),
		as_of: claim.as_of,
		confidence: claim.confidence,
		evidence_basis: claimEvidenceBasis(claim),
		verification: claim.verification,
		locator: claim.supported_by.map((support) => locatorText(support.locator)).join('; '),
		...(quantity && {
			quantity_text: quantityText(quantity),
			quantity_context: quantityContext(quantity) || undefined,
			value: quantity.value,
			low: first?.low,
			high: first?.high,
			range_meaning: first?.meaning,
			unit: quantity.unit,
			baseline: quantity.baseline,
			period: quantity.period,
			conditions: quantity.conditions,
			// Every range, for code that needs more than the first.
			quantity_json: JSON.stringify(quantity)
		})
	};
}

function nodeProperties(entry, context) {
	if (entry.type === 'Claim') return claimProperties(entry, context.updated);
	const out = {};
	for (const [name, spec] of Object.entries(TYPES[entry.type].fields)) if (!spec.rel && entry[name] !== undefined) out[name] = entry[name];
	if (entry.type === 'Source') {
		out.url ??= doiUrl(entry.doi);
		out.kind_label = sourceLabel(entry);
	}
	// The family by name as well as by relationship, for queries that only list models.
	if (entry.type === 'Model') out.family = entryTitle(context.index.get(entry.family) ?? { type: 'ModelFamily', name: entry.family });
	return out;
}

const withoutUndefined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** One node row per entry: `key` (the id) and its properties. */
export function nodeRow(entry, context) {
	return withoutUndefined({ key: entry.id, ...nodeProperties(entry, context) });
}

const relProperties = (link) => (link.detail ? { locator: locatorText(link.detail.locator), evidence_basis: link.detail.evidence_basis } : {});

/**
 * Entries as graph rows, in an order that depends only on their content.
 *
 * @param given      valid entries
 * @param reference  entries that exist elsewhere. Links to them are returned in
 *                   `external`, because a relationship cannot leave its store;
 *                 stored: entries that are already in the store the rows go to.
 *                   Links to them are relationships; they get no node row.
 * @returns {nodes: {label: rows}, relationships: [{from, type, to, rows: [{a, b, p}]}], external: [{from, type, to, a, b, p}]}
 */
export function toGraph(given, { reference = [], stored = [] } = {}) {
	// An entry built in memory may have its fields in any order; the rows must not show it.
	const entries = given.map(canonicalEntry);
	const own = new Map(entries.map((entry) => [entry.id, entry]));
	const inStore = new Set([...stored.map((entry) => entry.id), ...own.keys()]);
	const index = new Map([...[...reference, ...stored].map((entry) => [entry.id, entry]), ...own]);
	const context = { index, updated: updatedClaims([...index.values()]) };
	const nodes = {};
	for (const label of Object.keys(TYPES)) {
		const rows = byId(entries.filter((entry) => entry.type === label)).map((entry) => nodeRow(entry, context));
		if (rows.length > 0) nodes[label] = rows;
	}
	const groups = new Map();
	const external = [];
	for (const entry of byId(entries)) {
		for (const link of linksOf(entry)) {
			const target = index.get(link.id);
			if (!target) throw new Error(`${entry.id}: ${link.field} points to ${link.id}, which does not exist`);
			const end = { from: entry.type, type: link.rel, to: target.type };
			const row = { a: entry.id, b: link.id, p: relProperties(link) };
			if (!inStore.has(link.id)) external.push({ ...end, ...row });
			else {
				const key = `${end.from}.${end.type}.${end.to}`;
				if (!groups.has(key)) groups.set(key, { ...end, rows: [] });
				groups.get(key).rows.push(row);
			}
		}
	}
	const relationships = [...groups.keys()].sort(compareText).map((key) => {
		const group = groups.get(key);
		group.rows.sort((x, y) => compareText(x.a, y.a) || compareText(x.b, y.b));
		return group;
	});
	return { nodes, relationships, external };
}
