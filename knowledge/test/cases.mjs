// A small valid graph, and for every rule at least one change that breaks it
// and nothing else. Pure data and functions: the same cases run under node:test
// and in a browser.

import { entryPath, formatEntry } from '../core/index.mjs';

const source = (id, rest) => ({
	format: 1, type: 'Source', id, kind: 'journal-article', title: `Title of ${id}`, authors: ['A. Author'], year: 2024,
	doi: `10.1234/${id}`, peer_reviewed: 'yes', peer_review_basis: 'Invented for a test.', licence: 'CC-BY-4.0', open_access: 'open', as_of: '2027-01-01', ...rest
});
const claim = (id, from, rest) => ({
	format: 1, type: 'Claim', id, statement: `Statement of ${id}.`, basis: 'single-study', status: 'current', as_of: '2024', verification: 'checked',
	supported_by: [{ source: from, locator: { section: 'Abstract' }, evidence_basis: 'abstract' }], about: ['sensitivity'], ...rest
});
const degrees = (value) => ({ value, unit: 'K' });

/** Every value here is invented, to exercise the rules. */
export const validGraph = () => [
	source('report-a', { kind: 'assessment-report' }),
	source('report-b', { kind: 'assessment-report', year: 2030, supersedes: ['report-a'] }),
	source('paper'),
	source('preprint', { kind: 'preprint', peer_reviewed: 'no', peer_review_basis: undefined, is_preprint_of: ['paper'] }),
	source('data', { kind: 'dataset', peer_reviewed: 'unknown', peer_review_basis: undefined }),
	source('code', { kind: 'software', peer_reviewed: 'unknown', peer_review_basis: undefined, doi: undefined, url: 'https://example.org/code', version: '1.2' }),
	claim('assessed', 'report-a', { basis: 'assessed', quantity: { value: 3, ranges: [{ low: 2, high: 4, meaning: 'likely range' }], unit: 'K' }, confidence: ['high confidence'] }),
	claim('study', 'paper', { quantity: degrees(4), contrasts_with: ['assessed'] }),
	claim('old-study', 'paper', { quantity: degrees(5) }),
	{ format: 1, type: 'Concept', id: 'sensitivity', name: 'Sensitivity', aliases: ['S'], definition: 'A definition.', described_in: ['report-a'] },
	{ format: 1, type: 'Variable', id: 'temperature', name: 'Temperature', unit: 'K' },
	{ format: 1, type: 'ModelFamily', id: 'simple', name: 'Simple models' },
	{ format: 1, type: 'Model', id: 'model', name: 'Model', family: 'simple', computes: ['temperature'], summary: 'A model.', placeholder: true },
	{ format: 1, type: 'ScenarioSet', id: 'set', name: 'Set', as_of: '2024-05' },
	{ format: 1, type: 'Scenario', id: 'path', code: 'P', name: 'Path', in_set: 'set' },
	{ format: 1, type: 'Dataset', id: 'pack', name: 'Pack', manifest: 'packs/test/manifest.json', version: '1.0', licences: ['CC-BY-4.0'], provides: ['path'], described_in: ['data'] },
	{ format: 1, type: 'OpenQuestion', id: 'question', question: 'How sensitive?', about: ['sensitivity'] }
].map((entry) => JSON.parse(JSON.stringify(entry)));

export const validManifests = () =>
	new Map([['packs/test/manifest.json', { files: [{ source: { version: '1.0', doi: '10.1234/DATA' }, licence: { spdx: 'CC BY 4.0' } }] }]]);

/** Entries as files, the way a host reads them. */
export const asItems = (entries) => entries.map((entry) => ({ entry, path: entryPath(entry), text: formatEntry(entry) }));

const edit = (id, change) => (graph) => {
	change(graph.find((entry) => entry.id === id));
	return graph;
};
const addEntry = (entry) => (graph) => [...graph, JSON.parse(JSON.stringify(entry))];

/**
 * {rule, name, entries?: (valid graph) => entries, items?: (valid items) => items, options?}
 * Each must be reported under `rule` and under no other rule.
 */
export const failingCases = [
	{ rule: 'parse', name: 'a file that is not JSON', items: (items) => [...items, { path: 'knowledge/entries/concepts/x.json', text: '{', error: 'is not valid JSON' }] },
	{ rule: 'path', name: 'a file named after another id', items: (items) => items.map((item) => (item.entry.id === 'paper' ? { ...item, path: 'knowledge/entries/sources/other.json' } : item)) },
	{ rule: 'path', name: 'a file in the wrong directory', items: (items) => items.map((item) => (item.entry.id === 'paper' ? { ...item, path: 'knowledge/entries/claims/paper.json' } : item)) },
	{ rule: 'format', name: 'a file in another layout', items: (items) => items.map((item) => (item.entry.id === 'paper' ? { ...item, text: JSON.stringify(item.entry) } : item)) },
	{ rule: 'format', name: 'a field given twice, which JSON would hide', items: (items) => items.map((item) => (item.entry.id === 'paper' ? { ...item, text: item.text.replace('"year"', '"year": 1999,\n  "year"') } : item)) },
	{ rule: 'schema', name: 'an unknown field', entries: edit('path', (e) => (e.note = 'x')) },
	{ rule: 'schema', name: 'a label supplied by the entry', entries: edit('code', (e) => (e.kind_label = 'Peer-reviewed article')) },
	{ rule: 'schema', name: 'a missing field', entries: edit('question', (e) => delete e.question) },
	{ rule: 'schema', name: 'an unknown type', entries: addEntry({ format: 1, type: 'Opinion', id: 'x' }) },
	{ rule: 'schema', name: 'an unknown source kind', entries: edit('code', (e) => (e.kind = 'blog')) },
	{ rule: 'schema', name: 'a source without peer-review status', entries: edit('code', (e) => delete e.peer_reviewed) },
	{ rule: 'schema', name: 'a source without the date it was checked', entries: edit('code', (e) => delete e.as_of) },
	{ rule: 'schema', name: 'an impossible date', entries: edit('code', (e) => (e.as_of = '2027-02-30')) },
	{ rule: 'schema', name: 'a claim without a date', entries: edit('study', (e) => delete e.as_of) },
	{ rule: 'schema', name: 'a claim about nothing', entries: edit('study', (e) => delete e.about) },
	{ rule: 'schema', name: 'an id with a path in it', entries: addEntry({ format: 1, type: 'Concept', id: '../x', name: 'X' }) },
	{ rule: 'schema', name: 'a confidence term of our own', entries: edit('assessed', (e) => (e.confidence = ['pretty sure'])) },
	{ rule: 'schema', name: 'an address that is not https', entries: edit('code', (e) => (e.url = 'http://example.org')) },
	{ rule: 'schema', name: 'an address with credentials', entries: edit('code', (e) => (e.url = 'https://a:b@example.org')) },
	{ rule: 'schema', name: 'a manifest outside the pack directories', entries: edit('pack', (e) => (e.manifest = 'packs/../secrets/manifest.json')) },
	{ rule: 'order', name: 'a list of links out of order', entries: edit('question', (e) => (e.about = ['temperature', 'sensitivity'])) },
	{ rule: 'order', name: 'a link given twice', entries: edit('question', (e) => (e.about = ['sensitivity', 'sensitivity'])) },
	{ rule: 'text', name: 'an HTML tag', entries: edit('study', (e) => (e.statement = 'Warm <img src=x> air.')) },
	{ rule: 'text', name: 'a Markdown link', entries: edit('study', (e) => (e.statement = 'See [this](x).')) },
	{ rule: 'text', name: 'an address inside text', entries: edit('study', (e) => (e.statement = 'See https://example.org now.')) },
	{ rule: 'text', name: 'a line break', entries: edit('study', (e) => (e.statement = 'One\ntwo.')) },
	{ rule: 'text', name: 'a direction override', entries: edit('study', (e) => (e.statement = 'One \u202etwo.')) },
	{ rule: 'text', name: 'text over its limit', entries: edit('study', (e) => (e.statement = 'a'.repeat(601))) },
	{ rule: 'reserved-type', name: 'an Experiment', entries: addEntry({ format: 1, type: 'Experiment', id: 'x' }) },
	{ rule: 'reserved-type', name: 'a TippingElement', entries: addEntry({ format: 1, type: 'TippingElement', id: 'x' }) },
	{ rule: 'id-unique', name: 'one id for two types', items: (items) => [...items, ...asItems([{ format: 1, type: 'Concept', id: 'path', name: 'X' }])] },
	{ rule: 'id-retired', name: 'an id that was retired', options: { retired: [{ path: 'knowledge/retired/path.json', entry: { id: 'path', retired: '2027-01-01', reason: 'Merged.' } }] } },
	{ rule: 'id-retired', name: 'a retired id without a reason', options: { retired: [{ path: 'knowledge/retired/gone.json', entry: { id: 'gone', retired: '2027-01-01' } }] } },
	{ rule: 'link', name: 'a link to nothing', entries: edit('study', (e) => (e.about = ['nothing'])) },
	{ rule: 'link', name: 'a source that does not exist', entries: edit('study', (e) => (e.supported_by[0].source = 'nothing')) },
	{ rule: 'link', name: 'a link to the wrong type', entries: edit('path', (e) => (e.in_set = 'model')) },
	{ rule: 'cycle', name: 'a claim that supports itself', entries: edit('study', (e) => (e.supports = ['study'])) },
	{ rule: 'cycle', name: 'claims that update each other', entries: (graph) => edit('study', (e) => (e.updates = ['old-study']))(edit('old-study', (e) => (e.updates = ['study']))(graph)) },
	{ rule: 'claim-source', name: 'a source without a place in it', entries: edit('study', (e) => (e.supported_by[0].locator = {})) },
	{ rule: 'claim-source', name: 'the same source twice', entries: edit('study', (e) => e.supported_by.push({ ...e.supported_by[0], locator: { page: '3' } })) },
	{ rule: 'schema', name: 'a claim without a source', entries: edit('study', (e) => (e.supported_by = [])) },
	{ rule: 'schema', name: 'a quantity without a unit', entries: edit('study', (e) => delete e.quantity.unit) },
	{ rule: 'schema', name: 'a range that does not say what it means', entries: edit('assessed', (e) => delete e.quantity.ranges[0].meaning) },
	{ rule: 'quantity', name: 'a quantity without a number', entries: edit('study', (e) => (e.quantity = { unit: 'K' })) },
	{ rule: 'quantity', name: 'a range the wrong way round', entries: edit('assessed', (e) => (e.quantity.ranges[0] = { low: 4, high: 2, meaning: 'likely range' })) },
	{ rule: 'status', name: 'superseded by nothing', entries: edit('study', (e) => (e.status = 'superseded')) },
	{ rule: 'doi-syntax', name: 'a DOI in capitals', entries: edit('paper', (e) => (e.doi = '10.1234/PAPER')) },
	{ rule: 'doi-syntax', name: 'a DOI with its address', entries: edit('paper', (e) => (e.doi = 'https://doi.org/10.1234/paper')) },
	{ rule: 'doi-duplicate', name: 'two sources with one DOI', entries: edit('paper', (e) => (e.doi = '10.1234/preprint')) },
	{ rule: 'doi-required', name: 'an article without a DOI', entries: edit('paper', (e) => delete e.doi) },
	{ rule: 'doi-required', name: 'software without a version', entries: edit('code', (e) => delete e.version) },
	{ rule: 'peer-review', name: 'a peer-reviewed preprint', entries: edit('preprint', (e) => (e.peer_reviewed = 'yes')) },
	{ rule: 'peer-review', name: 'peer review without saying how it is known', entries: edit('paper', (e) => delete e.peer_review_basis) },
	{ rule: 'unsourced', name: 'a summary from nowhere', entries: edit('model', (e) => delete e.placeholder) },
	{ rule: 'assessed-basis', name: 'a single paper called assessed', entries: edit('study', (e) => (e.basis = 'assessed')) },
	{ rule: 'assessed-basis', name: 'a paper slipped in beside the report', entries: edit('assessed', (e) => e.supported_by.push({ source: 'paper', locator: { page: '1' }, evidence_basis: 'abstract' })) },
	{ rule: 'assessed-protected', name: 'a paper that updates an assessed value', entries: edit('study', (e) => (e.updates = ['assessed'])) },
	{ rule: 'assessed-protected', name: 'an assessed claim contested by a paper', entries: edit('assessed', (e) => (e.status = 'contested')) },
	{ rule: 'assessed-protected', name: 'a paper that supersedes an assessment report', entries: edit('paper', (e) => (e.supersedes = ['report-a'])) },
	{ rule: 'dataset-manifest', name: 'a manifest that does not exist', options: { manifests: new Map() } },
	{ rule: 'dataset-manifest', name: 'another version than the manifest', entries: edit('pack', (e) => (e.version = '2.0')) },
	{ rule: 'dataset-manifest', name: 'another licence than the manifest', entries: edit('pack', (e) => (e.licences = ['CC0-1.0'])) },
	{ rule: 'dataset-manifest', name: 'another DOI than the manifest', entries: edit('pack', (e) => (e.described_in = ['code'])) }
];

/** The items and options of one case, ready for `validateEntries`. */
export function prepareCase(test) {
	let entries = validGraph();
	if (test.entries) entries = test.entries(entries);
	// Entries whose shape is broken may have no path or canonical text.
	let items = entries.map((entry) => {
		try {
			return asItems([entry])[0];
		} catch {
			return { entry };
		}
	});
	// A case about order must keep the order it was given: canonical text would sort it.
	if (test.rule === 'order') items = items.map(({ entry }) => ({ entry }));
	if (test.items) items = test.items(items);
	return { items, options: { manifests: validManifests(), ...test.options } };
}
