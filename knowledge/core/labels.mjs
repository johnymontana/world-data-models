// What the interface and the reports say about an entry. Every label is
// computed from the entry's fields; no entry can supply its own.

import { compareText } from './text.mjs';
import { TYPES } from './schema.mjs';

const KIND_LABELS = {
	'journal-article': { yes: 'Peer-reviewed article', no: 'Journal article, not peer reviewed', unknown: 'Journal article, peer review unknown' },
	preprint: 'Preprint, not peer reviewed',
	'assessment-report': 'Assessment report',
	report: 'Report',
	'working-paper': 'Working paper',
	'technical-note': 'Technical note',
	dataset: 'Dataset',
	software: 'Software',
	book: 'Book',
	other: 'Other source'
};
// Kinds whose name says nothing about review, and where a reader would want to know.
const SAY_REVIEW = new Set(['report', 'working-paper', 'technical-note', 'book', 'other']);
const REVIEW = { yes: 'peer reviewed', no: 'not peer reviewed', unknown: 'peer review unknown' };

/** For example "Peer-reviewed article", "Preprint, not peer reviewed", "Dataset". */
export function sourceLabel(source) {
	const label = KIND_LABELS[source.kind];
	if (typeof label === 'object') return label[source.peer_reviewed];
	return SAY_REVIEW.has(source.kind) ? `${label}, ${REVIEW[source.peer_reviewed]}` : label;
}

const BASIS_LABELS = {
	assessed: 'Assessed',
	'single-study': 'Single study',
	synthesis: 'Synthesis of studies',
	observation: 'Observation',
	'model-result': 'Model result',
	definition: 'Definition'
};
export const basisLabel = (claim) => BASIS_LABELS[claim.basis];

/** "from the full text" if any source was read in full, else "from the abstract only". */
export const claimEvidenceBasis = (claim) => (claim.supported_by.some((support) => support.evidence_basis === 'full-text') ? 'full-text' : 'abstract');
export const evidenceLabel = (claim) => (claimEvidenceBasis(claim) === 'full-text' ? 'From the full text' : 'From the abstract only');

/** "Section A.4.4, Table 7.13, p. 11". */
export function locatorText(locator) {
	const page = locator.page && (/^\d/.test(locator.page) ? `p. ${locator.page}` : locator.page);
	return [locator.section, locator.table, locator.figure, page].filter(Boolean).join(', ');
}

/** "2.5 to 4", "above 1.5", "below 5". */
export function rangeText(range) {
	if (range.low === undefined) return `below ${range.high}`;
	if (range.high === undefined) return `above ${range.low}`;
	return `${range.low} to ${range.high}`;
}

/** The value as shown: "3 °C; 2.5 to 4 °C (likely range); 2 to 5 °C (very likely range)". */
export function quantityText(quantity) {
	if (!quantity) return '';
	const unit = quantity.unit === '1' ? '' : ` ${quantity.unit}`;
	const parts = quantity.value === undefined ? [] : [`${quantity.value}${unit}`];
	for (const range of quantity.ranges ?? []) {
		const meaning = [range.meaning, ...(range.confidence ?? [])].join(', ');
		parts.push(`${rangeText(range)}${unit} (${meaning})`);
	}
	return parts.join('; ');
}

/** What the value is relative to and when it holds, or ''. */
export const quantityContext = (quantity) =>
	quantity ? [quantity.baseline && `relative to ${quantity.baseline}`, quantity.period && `for ${quantity.period}`, quantity.conditions].filter(Boolean).join('; ') : '';

/** The value together with what it is relative to and when it holds: "2.7 °C · relative to 1850-1900; for 2081-2100". */
export const quantityInContext = (quantity) => [quantityText(quantity), quantityContext(quantity)].filter(Boolean).join(' · ');

/** The text a person knows an entry by: its title, name, question or statement. */
export const entryTitle = (entry) => entry[TYPES[entry.type].title];

/** Sorted copy by id, in the same order in every host. */
export const byId = (entries) => [...entries].sort((a, b) => compareText(a.id, b.id));
