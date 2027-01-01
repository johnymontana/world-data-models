// What kind of source a record describes, whether it was peer reviewed, and
// under which licence it is. Decided from registry metadata and the short lists
// below, never by a model. Where the record cannot settle it, the weaker answer
// is used and a doubt is noted for the report.

/**
 * Assessment reports, by DOI. Registries record them as books or reports, and a
 * title proves nothing, so this list is the only way to the kind
 * `assessment-report`, which protects a source's values from being replaced.
 * To add one, check its DOI at the registry and say here who wrote the report
 * and why it is an assessment. Chapters have a dot and three digits behind.
 */
export const ASSESSMENT_REPORTS = [
	// IPCC reports: written by author teams that governments nominate, with expert
	// and government review. Checked at Crossref on 2027-01-01.
	{ doi: '10.1017/cbo9781107415324', name: 'IPCC AR5 Working Group I (2013)' },
	{ doi: '10.1017/cbo9781107415379', name: 'IPCC AR5 Working Group II, Part A (2014)' },
	{ doi: '10.1017/cbo9781107415386', name: 'IPCC AR5 Working Group II, Part B (2014)' },
	{ doi: '10.1017/cbo9781107415416', name: 'IPCC AR5 Working Group III (2014)' },
	{ doi: '10.1017/9781009157940', name: 'IPCC Special Report on Global Warming of 1.5 °C (2018)' },
	{ doi: '10.1017/9781009157988', name: 'IPCC Special Report on Climate Change and Land (2019)' },
	{ doi: '10.1017/9781009157964', name: 'IPCC Special Report on the Ocean and Cryosphere (2019)' },
	{ doi: '10.1017/9781009157896', name: 'IPCC AR6 Working Group I (2021)' },
	{ doi: '10.1017/9781009325844', name: 'IPCC AR6 Working Group II (2022)' },
	{ doi: '10.1017/9781009157926', name: 'IPCC AR6 Working Group III (2022)' },
	{ doi: '10.59327/ipcc/ar6-9789291691647', name: 'IPCC AR6 Synthesis Report (2023)' }
];
const ASSESSMENT_REVIEW = 'The IPCC factsheet on its review process: drafts go through expert review, then expert and government review.';
export const assessmentReport = (doi) => ASSESSMENT_REPORTS.find((report) => doi === report.doi || (doi.startsWith(`${report.doi}.`) && /^\.\d{3}$/.test(doi.slice(report.doi.length))));

const CROSSREF = {
	'journal-article': 'journal-article', report: 'report', 'report-component': 'report', 'report-series': 'report',
	book: 'book', monograph: 'book', 'edited-book': 'book', 'reference-book': 'book', 'book-chapter': 'book', 'book-part': 'book', 'book-section': 'book',
	dataset: 'dataset', database: 'dataset'
};
const DATACITE = { Preprint: 'preprint', JournalArticle: 'journal-article', DataPaper: 'journal-article', Dataset: 'dataset', Software: 'software', ComputationalNotebook: 'software', Report: 'report', Book: 'book', BookChapter: 'book' };
// Series that post papers before or without review, under a type that does not say so.
const DISCUSSION = /\bdiscussions?$|^ssrn\b|^(?:arxiv|biorxiv|medrxiv|eartharxiv|essoar|research square|preprints\.org)\b/i;

/**
 * @param facts  {doi, registry, type, subtype, title, container, institution, reviews}
 * @param known  entries of the graph, whose reviewed journals count
 * @returns {kind, peer_reviewed, peer_review_basis?, doubts: [text]}
 */
export function classify(facts, known = []) {
	const doubts = [];
	const { doi, registry, type, subtype, container, institution } = facts;
	const report = assessmentReport(doi);
	if (report) return { kind: 'assessment-report', peer_reviewed: 'yes', peer_review_basis: ASSESSMENT_REVIEW, doubts };
	let kind = registry === 'DataCite' ? DATACITE[type] : CROSSREF[type];
	if (registry === 'Crossref' && type === 'posted-content') kind = subtype === 'preprint' || !subtype ? 'preprint' : subtype === 'working_paper' ? 'working-paper' : undefined;
	if (registry === 'OpenAlex') kind = { article: 'journal-article', preprint: 'preprint', dataset: 'dataset', software: 'software', report: 'report', book: 'book', 'book-chapter': 'book' }[type];
	if (['journal-article', undefined].includes(kind) && (DISCUSSION.test(container ?? '') || DISCUSSION.test(institution ?? '') || doi.startsWith('10.48550/'))) kind = 'preprint';
	if (!kind) {
		kind = 'other';
		doubts.push(`${registry} records the type as "${[type, subtype].filter(Boolean).join(', ') || 'none'}", which does not settle what kind of source this is; it is recorded as "other"`);
	}
	if (kind === 'preprint') return { kind, peer_reviewed: 'no', doubts };
	if (['report', 'book'].includes(kind) && /assess/i.test(facts.title ?? '')) doubts.push('The title speaks of an assessment, but the work is not on the reviewed list of assessment reports; it is recorded as an ordinary ' + kind);
	if (kind === 'report') doubts.push('The registry does not tell a report from a working paper');
	if (kind !== 'journal-article') return { kind, peer_reviewed: 'unknown', doubts };
	if (facts.reviews > 0) return { kind, peer_reviewed: 'yes', peer_review_basis: `${registry} links ${facts.reviews} published referee reports or replies to this article.`, doubts };
	// A journal whose process someone already looked up for the graph. Its name
	// proves nothing, because whoever deposits a record types it: the DOI must also
	// come from the same publisher, whose prefix nobody else can register under.
	const prefix = doi.split('/')[0];
	const same = registry === 'Crossref' && known.find((entry) => entry.type === 'Source' && entry.doi?.split('/')[0] === prefix && entry.kind === 'journal-article' && entry.container === container && entry.peer_reviewed === 'yes' && /\bevery (?:paper|article)\b/.test(entry.peer_review_basis ?? ''));
	if (same) return { kind, peer_reviewed: 'yes', peer_review_basis: same.peer_review_basis, doubts };
	doubts.push('The registry calls this a journal article but does not say whether it was peer reviewed');
	return { kind, peer_reviewed: 'unknown', doubts };
}

const LICENCES = [
	[/^creativecommons\.org\/licenses\/(by(?:-nc)?(?:-nd|-sa)?)\/(\d\.\d)(?:\/|$)/, (m) => `CC-${m[1].toUpperCase()}-${m[2]}`],
	[/^creativecommons\.org\/publicdomain\/zero\/1\.0/, () => 'CC0-1.0'],
	[/^creativecommons\.org\/publicdomain\/mark\/1\.0/, () => 'CC-PDM-1.0'],
	[/^(?:www\.)?apache\.org\/licenses\/license-2\.0/, () => 'Apache-2.0'],
	[/^(?:www\.)?opensource\.org\/licenses?\/mit/, () => 'MIT'],
	[/^arxiv\.org\/licenses\/nonexclusive-distrib/, () => 'arXiv non-exclusive licence']
];
const SPDX = [/^cc-(by(?:-nc)?(?:-nd|-sa)?)-(\d\.\d)$/i, /^(cc0-1\.0|apache-2\.0|mit|bsd-[23]-clause|gpl-[23]\.0(?:-only|-or-later)?|agpl-3\.0(?:-only|-or-later)?|lgpl-[23]\.[01](?:-only|-or-later)?|mpl-2\.0|odbl-1\.0|etalab-2\.0)$/i];

/** A licence by address or SPDX id: {licence, licence_url?}, or null if neither says anything. */
export function readLicence({ url, id } = {}) {
	const named = SPDX[0].exec(id ?? '');
	const https = typeof url === 'string' && /^https?:\/\/\S+$/.test(url) ? url.replace(/^http:/, 'https:').replace(/\/legalcode(?:\.\w+)?$/, '/') : undefined;
	if (named) return { licence: `CC-${named[1].toUpperCase()}-${named[2]}`, licence_url: `https://creativecommons.org/licenses/${named[1].toLowerCase()}/${named[2]}/` };
	const address = https?.slice('https://'.length).toLowerCase();
	for (const [pattern, name] of LICENCES) {
		const match = pattern.exec(address ?? '');
		if (match) return { licence: name(match), licence_url: https };
	}
	if (SPDX[1].test(id ?? '')) return { licence: id.toUpperCase().replace('APACHE', 'Apache').replace('-CLAUSE', '-Clause').replace('-ONLY', '-only').replace('-OR-LATER', '-or-later').replace('ODBL', 'ODbL').replace('ETALAB', 'etalab'), ...(https && { licence_url: https }) };
	return https ? { licence: 'publisher terms', licence_url: https } : null;
}

/** Free to copy and adapt, for any purpose: the text of such a work may be fetched. */
export const isOpenLicence = (licence) => /^(?:CC-BY|CC-BY-SA)-\d\.\d$|^(?:CC0-1\.0|CC-PDM-1\.0|Apache-2\.0|MIT|BSD-[23]-Clause)$/.test(licence ?? '');
/**
 * True if a short, attributed quotation may be stored in this CC BY 4.0
 * repository. Works that forbid commercial use or changes, and works under
 * their publisher's terms, are quoted in the report and nowhere else.
 */
export const mayStoreQuote = (licence) => /^(?:CC-BY|CC-BY-SA)-\d\.\d$|^CC0-1\.0$|^CC-PDM-1\.0$/.test(licence ?? '');
