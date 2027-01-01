// What the knowledge page says about an entry. Labels and quantities come from
// the shared core, so that this page, the importers and the reports agree.

import {
	CONFIDENCE_TERMS,
	LIBRARY_LABEL,
	basisLabel,
	doiUrl,
	evidenceLabel,
	quantityInContext,
	quantityText,
	sourceLabel,
	urlProblem,
	type Claim,
	type EntryType,
	type EvidenceBasis,
	type Quantity,
	type Source
} from '../../../../knowledge/core/index.mjs';
import { experiments } from '../experiments/catalogue';
import { byStanding, isAssessed, type EntryDetail, type Item, type Link } from './queries';

export { LIBRARY_LABEL };

export const TYPE_NAMES: Record<EntryType, { one: string; many: string }> = {
	Source: { one: 'Source', many: 'Sources' },
	Claim: { one: 'Claim', many: 'Claims' },
	Concept: { one: 'Concept', many: 'Concepts' },
	Variable: { one: 'Variable', many: 'Variables' },
	ModelFamily: { one: 'Model family', many: 'Model families' },
	Model: { one: 'Model', many: 'Models' },
	ScenarioSet: { one: 'Scenario set', many: 'Scenario sets' },
	Scenario: { one: 'Scenario', many: 'Scenarios' },
	Dataset: { one: 'Dataset', many: 'Datasets' },
	OpenQuestion: { one: 'Open question', many: 'Open questions' },
	Experiment: { one: 'Experiment', many: 'Experiments' }
};

/** The last part of an experiment's address, `/experiments/<slug>`. A library entry has no page in the app. */
export const experimentSlug = (item: Item): string | undefined =>
	item.type === 'Experiment' && item.origin === 'knowledge' ? experiments.find(({ entry }) => entry.id === item.id)?.slug : undefined;

const text = (item: Item, name: string, between = ', '): string => {
	const value = item.p[name];
	return value === undefined ? '' : Array.isArray(value) ? value.join(between) : String(value);
};
const quantityOf = (claim: Item): Quantity | undefined => (claim.p.quantity_json ? (JSON.parse(String(claim.p.quantity_json)) as Quantity) : undefined);

export const sourceKind = (source: Item): string => sourceLabel(source.p as unknown as Source);
export const evidenceText = (evidence_basis: EvidenceBasis): string => evidenceLabel({ supported_by: [{ source: '', locator: {}, evidence_basis }] });
const TO_VERIFY = 'To verify: not yet compared with the published source';

/** One line for a list: what kind of statement it is, its value in context, and its date. */
export function summary(item: Item): string[] {
	switch (item.type) {
		case 'Claim':
			return [quantityInContext(quantityOf(item)), basisLabel(item.p as unknown as Claim), `as of ${item.p.as_of}`].filter(Boolean);
		case 'Source':
			return [sourceKind(item), text(item, 'year')];
		case 'Scenario':
			return [text(item, 'code')];
		case 'Variable':
			return [text(item, 'unit')].filter(Boolean);
		default:
			return [];
	}
}

/** What a reader must not miss about an entry, in a list and in its own view. */
export function cautions(item: Item): string[] {
	const out: string[] = [];
	if (item.type === 'Claim') {
		if (item.p.status !== 'current') out.push(item.p.status === 'superseded' ? 'Superseded by a later claim' : 'Contested');
		if (item.p.verification === 'to-verify') out.push(TO_VERIFY);
		if (item.p.evidence_basis === 'abstract') out.push(evidenceText('abstract'));
	}
	if (item.p.placeholder === true) out.push('Placeholder: no source yet');
	return out;
}

export interface Fact {
	/** The entry's field, for a stable handle in tests. */
	field: string;
	label: string;
	text: string;
	/** An address on the web, checked to be https. */
	href?: string;
}

const safe = (url: string): string | undefined => (url && urlProblem(url) === null ? url : undefined);
const MOST_AUTHORS = 10;

const REVIEW = { yes: 'Yes', no: 'No', unknown: 'Unknown' } as Record<string, string>;
const ACCESS = { open: 'Open', 'free-to-read': 'Free to read', closed: 'Closed', unknown: 'Unknown' } as Record<string, string>;

const hasTerm = (words: string): boolean => CONFIDENCE_TERMS.some((term) => words.toLowerCase().includes(term));

/**
 * The terms recorded for the claim. Without any, where its own words hold one:
 * a term there can be about a part of the claim, so it is pointed to, not repeated.
 */
function confidenceText(item: Item, quantity: Quantity | undefined): string {
	const recorded = text(item, 'confidence');
	if (recorded) return recorded;
	const places = [
		...(hasTerm(text(item, 'statement')) ? ['the statement'] : []),
		...(quantity?.ranges?.some((range) => range.confidence || hasTerm(range.meaning)) ? ['the range'] : [])
	];
	return places.length > 0 ? `No separate term recorded: see the wording of ${places.join(' and ')}` : 'No term recorded in this entry';
}

/** Whether what a claim rests on was peer reviewed: one word if all its sources agree, else source by source. */
function reviewText(item: Item): string {
	const found = new Set(item.sources.map((source) => source.id));
	const sources = [
		...item.sources.map((source) => ({ title: source.title, review: REVIEW[text(source, 'peer_reviewed')] ?? REVIEW.unknown! })),
		// A library claim can cite a source the shared graph no longer has.
		...((item.p.ref_supported_by as string[] | undefined) ?? []).filter((id) => !found.has(id)).map((id) => ({ title: id, review: REVIEW.unknown! }))
	];
	const reviews = new Set(sources.map((source) => source.review));
	return reviews.size > 1 ? sources.map(({ title, review }) => `${review}: ${title}`).join('; ') : [...reviews].join('');
}

function claimFacts(item: Item): Fact[] {
	const quantity = quantityOf(item);
	const checked = item.origin === 'library' ? 'The import marked it as compared with the source' : 'Compared with the source document';
	return [
		{ field: 'value', label: 'Value', text: quantityText(quantity) },
		{ field: 'baseline', label: 'Relative to', text: quantity?.baseline ?? '' },
		{ field: 'period', label: 'Period', text: quantity?.period ?? '' },
		{ field: 'conditions', label: 'Conditions', text: quantity?.conditions ?? '' },
		{ field: 'basis', label: 'Basis', text: basisLabel(item.p as unknown as Claim) },
		{ field: 'confidence', label: 'Confidence', text: confidenceText(item, quantity) },
		{ field: 'peer_reviewed', label: 'Peer reviewed', text: reviewText(item) },
		{ field: 'as_of', label: 'As of', text: text(item, 'as_of') },
		{ field: 'verification', label: 'Checked', text: item.p.verification === 'checked' ? checked : TO_VERIFY },
		{ field: 'evidence_basis', label: 'Read', text: evidenceText(item.p.evidence_basis as EvidenceBasis) }
	];
}

function sourceFacts(item: Item): Fact[] {
	const authors = item.p.authors as string[];
	const doi = text(item, 'doi');
	const url = text(item, 'url');
	return [
		{ field: 'kind', label: 'Kind', text: sourceKind(item) },
		{ field: 'authors', label: 'Authors', text: authors.length > MOST_AUTHORS ? `${authors.slice(0, MOST_AUTHORS).join(', ')} and ${authors.length - MOST_AUTHORS} more` : authors.join(', ') },
		{ field: 'year', label: 'Year', text: text(item, 'year') },
		{ field: 'container', label: 'Published in', text: text(item, 'container') },
		{ field: 'version', label: 'Version', text: text(item, 'version') },
		doi ? { field: 'doi', label: 'DOI', text: doi, href: doiUrl(doi) } : { field: 'url', label: 'Address', text: url, href: safe(url) },
		{ field: 'peer_reviewed', label: 'Peer reviewed', text: [REVIEW[text(item, 'peer_reviewed')], text(item, 'peer_review_basis')].filter(Boolean).join('. ') },
		{ field: 'open_access', label: 'Access', text: ACCESS[text(item, 'open_access')] ?? '' },
		{ field: 'as_of', label: 'Record as of', text: text(item, 'as_of') }
	];
}

const DESCRIPTIONS: [field: string, label: string][] = [
	['code', 'Code'],
	['unit', 'Unit'],
	['definition', 'Definition'],
	['summary', 'Summary'],
	['structure', 'Structure'],
	['design', 'Design'],
	['framing', 'How to read it'],
	['leaves_out', 'What it leaves out'],
	['aliases', 'Also called'],
	['as_of', 'As of'],
	['manifest', 'Manifest'],
	['version', 'Version'],
	['licences', 'Licences'],
	['licence', 'Licence'],
	['url', 'Address']
];

/** The fields of an entry that have a value. */
export function facts(item: Item): Fact[] {
	const all =
		item.type === 'Claim'
			? claimFacts(item)
			: item.type === 'Source'
				? sourceFacts(item)
				: DESCRIPTIONS.map(([field, label]): Fact => ({ field, label, text: text(item, field, field === 'leaves_out' ? ' ' : undefined), href: field === 'url' ? safe(text(item, field)) : undefined }));
	return all.filter((fact) => fact.text !== '');
}

const CHECKS = { passed: 'Passed', failed: 'Failed', 'not-run': 'Not run' } as Record<string, string>;

/** How a library entry came to be. */
export function provenance(item: Item): Fact[] {
	if (item.origin !== 'library') return [];
	return [
		{ field: 'imported_at', label: 'Imported at', text: text(item, 'imported_at') },
		{ field: 'model', label: 'Read by', text: `${text(item, 'model')} (${text(item, 'provider')}), import tool ${text(item, 'tool_version')}` },
		{ field: 'check_result', label: 'Check against the text', text: CHECKS[text(item, 'check_result')] ?? '' },
		// Recorded only if another provider than the one that read it did the check.
		{ field: 'check_model', label: 'Checked by', text: item.p.check_model ? `${text(item, 'check_model')} (${text(item, 'check_provider')})` : '' },
		{ field: 'user_confirmed', label: 'Confirmed by you', text: item.p.user_confirmed === true ? 'Yes' : 'No' }
	].filter((fact) => fact.text !== '');
}

const HEADINGS: Record<string, { out: string; in: string }> = {
	SUPPORTED_BY: { out: 'Sources', in: 'Claims from this source' },
	UPDATES: { out: 'Updates', in: 'Updated by' },
	SUPPORTS: { out: 'Supports', in: 'Supported by these results' },
	CONTRASTS_WITH: { out: 'Contrasts with', in: 'These results contrast with it' },
	ABOUT: { out: 'About', in: 'Claims about it' },
	ADDRESSES: { out: 'The question it is about', in: 'Experiments on this question' },
	SHOWS: { out: 'Claims it shows', in: 'Experiments that show it' },
	USES: { out: 'Uses', in: 'Experiments that use it' },
	DESCRIBED_IN: { out: 'Described in', in: 'Entries it describes' },
	IN_FAMILY: { out: 'Model family', in: 'Models in this family' },
	TAKES: { out: 'Takes', in: 'Models that take it' },
	COMPUTES: { out: 'Computes', in: 'Models that compute it' },
	IN_SET: { out: 'Scenario set', in: 'Scenarios in this set' },
	SUCCEEDS: { out: 'Succeeds', in: 'Succeeded by' },
	PROVIDES: { out: 'Provides', in: 'Datasets that provide it' },
	IS_VERSION_OF: { out: 'A version of', in: 'Other versions' },
	IS_PREPRINT_OF: { out: 'Preprint of', in: 'Preprint' },
	SUPERSEDES: { out: 'Supersedes', in: 'Superseded by' }
};
export const LINK_TYPES = Object.keys(HEADINGS);

export interface Group {
	heading: string;
	links: Link[];
}

/** Assessed values under a heading of their own, before every other result. Two claims are never merged into one number. */
function standing(heading: string, links: Link[]): Group[] {
	const assessed = links.filter((l) => l.item && isAssessed(l.item));
	const others = links.filter((l) => !assessed.includes(l));
	return [
		{ heading: `${heading}: assessed`, links: assessed },
		{ heading: `${heading}: other results, oldest first`, links: others }
	];
}

/** An entry's links under headings, in the order of the table above, claims in order of standing. */
export function groups({ links, related }: EntryDetail): Group[] {
	const out: Group[] = [];
	for (const [rel, heading] of Object.entries(HEADINGS)) {
		for (const direction of ['out', 'in'] as const) {
			const of = links.filter((l) => l.rel === rel && l.direction === direction);
			if (rel === 'ABOUT' && direction === 'in') {
				out.push({ heading: 'Open questions about it', links: of.filter((l) => l.item?.type === 'OpenQuestion') });
				out.push(...standing(heading.in, of.filter((l) => l.item?.type === 'Claim')));
			} else out.push({ heading: heading[direction], links: of });
		}
	}
	out.push(...standing('Claims about the same concepts', related.map((item) => ({ rel: 'ABOUT', direction: 'in', id: item.id, item }))));
	const inOrder = ({ heading, links: of }: Group): Group => ({
		heading,
		links: of.every((l) => l.item?.type === 'Claim') ? of.toSorted((a, b) => byStanding(a.item!, b.item!)) : of
	});
	return out.filter((group) => group.links.length > 0).map(inOrder);
}
