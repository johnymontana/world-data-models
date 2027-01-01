import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	RULES, TYPES, buildPack, classifyChange, compareEntries, doiUrl, escapeMarkdown, formatEntry, impactMarkdown, isDoi, jsonSchema, knownItems, libraryLabel,
	normaliseDoi, parseEntry, provenanceProblems, quantityText, sourceLabel, textProblem, toGraph, toLibraryRows, unretiredIds, validateEntries
} from '../core/index.mjs';
import { asItems, failingCases, prepareCase, validGraph, validManifests } from './cases.mjs';

const coreDir = join(import.meta.dirname, '..', 'core');

test('the shared core imports nothing but itself and uses no Node globals', () => {
	for (const file of readdirSync(coreDir).filter((name) => name.endsWith('.mjs'))) {
		const code = readFileSync(join(coreDir, file), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
		for (const [, from] of code.matchAll(/\bfrom '([^']+)'/g)) assert.match(from, /^\.\/[a-z]+\.mjs$/, `${file} imports ${from}`);
		assert.doesNotMatch(code, /\b(process|Buffer|require|__dirname)\b|\bimport\(/, file);
	}
});

test('DOIs are normalised, and nothing else passes for one', () => {
	for (const text of ['10.5194/GMD-14-3007-2021', 'doi:10.5194/gmd-14-3007-2021', ' https://doi.org/10.5194/gmd-14-3007-2021 ', 'http://dx.doi.org/10.5194/gmd-14-3007-2021?x=1', 'doi.org/10.5194%2Fgmd-14-3007-2021', '10.5194/gmd-14-3007-2021.']) {
		assert.equal(normaliseDoi(text), '10.5194/gmd-14-3007-2021', text);
	}
	assert.equal(normaliseDoi('(10.1016/s0140-6736(05)12345-6)'.slice(1)), '10.1016/s0140-6736(05)12345-6');
	assert.equal(normaliseDoi('10.1175/1520-0477(1993)074<0001:AB>2.0.CO;2'), '10.1175/1520-0477(1993)074<0001:ab>2.0.co;2');
	for (const text of ['', '11.1234/x', '10.12/x', '10.1234/', '10.1234/a b', '10.1234/$(id)', '10.1234/`id`', '10.1234/a"b', '10.1234/a\nb', 'https://example.org/10.1234/x', null, 7, '10.1234/' + 'x'.repeat(300), 'https://doi.org/%E0%A4%A']) {
		assert.equal(normaliseDoi(text), null, String(text));
	}
	assert.equal(isDoi('10.1234/ABC'), false);
	assert.equal(doiUrl('10.1234/a<b>#c'), 'https://doi.org/10.1234/a%3Cb%3E%23c');
});

test('plain text may compare and use units, but not carry markup', () => {
	for (const text of ['Warming stays <2 °C & >1.5 °C', 'Fe2+ at 5% [90% range]', 'van der Œ’s “test”']) assert.equal(textProblem(text, 100), null, text);
	for (const text of ['<b>', 'a </p>', '<!-- x', 'a &lt; b', '&#64;x', '`x`', ' x', 'a  b', 'e\u0301', 'a\u200bb', 'x javascript:y', '\ud800']) assert.notEqual(textProblem(text, 100), null, JSON.stringify(text));
});

test('the example graph is valid', () => {
	assert.deepEqual(validateEntries(asItems(validGraph()), { manifests: validManifests() }), []);
});

for (const item of failingCases) {
	test(`rule ${item.rule}: ${item.name}`, () => {
		const { items, options } = prepareCase(item);
		const problems = validateEntries(items, options);
		assert.ok(problems.length > 0, 'nothing was reported');
		// A broken entry also breaks the links to it; those reports say so.
		const own = problems.filter((problem) => !(problem.rule === 'link' && item.rule !== 'link' && /is not valid$/.test(problem.message)));
		assert.deepEqual([...new Set(own.map((problem) => problem.rule))], [item.rule], JSON.stringify(problems));
	});
}

test('every rule has a failing case', () => {
	assert.deepEqual(Object.keys(RULES).filter((rule) => !failingCases.some((item) => item.rule === rule)), []);
});

test('problems do not depend on the order of the entries', () => {
	const { items, options } = prepareCase(failingCases.find((item) => item.name === 'a paper slipped in beside the report'));
	assert.deepEqual(validateEntries([...items].reverse(), options), validateEntries(items, options));
});

test('an assessment report may update an assessed value', () => {
	const graph = validGraph();
	const base = graph.find((entry) => entry.id === 'assessed');
	graph.push({ ...base, id: 'assessed-b', supported_by: [{ ...base.supported_by[0], source: 'report-b' }], updates: ['assessed'], quantity: { value: 3.1, unit: 'K' } });
	assert.deepEqual(validateEntries(asItems(graph), { manifests: validManifests() }), []);
	const { nodes } = toGraph(graph);
	assert.equal(nodes.Claim.find((row) => row.key === 'assessed').status, 'superseded', 'shown as superseded although its file says current');
	const impact = compareEntries(validGraph(), graph);
	assert.deepEqual(impact.quantities.map(({ id, reason, by, before, after }) => ({ id, reason, by, before, after })), [{ id: 'assessed', reason: 'superseded', by: ['assessed-b'], before: '3 K; 2 to 4 K (likely range)', after: '3.1 K' }]);
});

test('reading and writing an entry gives the same bytes, whatever order it came in', () => {
	for (const entry of validGraph()) {
		const text = formatEntry(entry);
		assert.equal(formatEntry(parseEntry(text)), text);
		assert.equal(formatEntry(Object.fromEntries(Object.entries(entry).reverse())), text);
	}
	assert.throws(() => parseEntry('{"a":'), /not valid JSON/);
});

test('labels come from the kind and the peer-review status', () => {
	const label = (kind, peer_reviewed) => sourceLabel({ kind, peer_reviewed });
	assert.equal(label('journal-article', 'yes'), 'Peer-reviewed article');
	assert.equal(label('journal-article', 'unknown'), 'Journal article, peer review unknown');
	assert.equal(label('preprint', 'no'), 'Preprint, not peer reviewed');
	assert.equal(label('assessment-report', 'yes'), 'Assessment report');
	assert.equal(label('report', 'no'), 'Report, not peer reviewed');
	assert.equal(label('dataset', 'unknown'), 'Dataset');
	assert.equal(quantityText({ ranges: [{ low: 1.5, meaning: 'virtually certain' }], unit: '1' }), 'above 1.5 (virtually certain)');
});

test('the pack is the same for the same entries, and its rows are flat', async () => {
	const one = await buildPack(validGraph());
	const shuffled = validGraph().reverse().map((entry) => Object.fromEntries(Object.entries(entry).reverse()));
	assert.deepEqual(await buildPack(shuffled), one);
	assert.equal(one.manifest.nodes, validGraph().length);
	assert.equal(one.manifest.placeholder, true);
	assert.deepEqual(one.manifest.placeholder_entries, ['model']);
	assert.equal(one.manifest.built, '2027-01-01');
	for (const { file, text } of one.files.slice(0, -1)) {
		for (const row of text.trim().split('\n').map((line) => JSON.parse(line))) {
			for (const value of Object.values(file.startsWith('rels') ? row.p : row)) {
				const flat = (v) => ['string', 'number', 'boolean'].includes(typeof v);
				assert.ok(Array.isArray(value) ? value.every(flat) : flat(value), `${file}: ${JSON.stringify(value)}`);
			}
		}
	}
	assert.ok(!one.files.some(({ text }) => text.includes('undefined')));
});

test('changes are classed by what they touch, links included', () => {
	const before = asItems(validGraph());
	const withEntry = (entry) => [...before, ...asItems([entry])];
	const edited = (id, change) => {
		const graph = validGraph();
		change(graph.find((entry) => entry.id === id));
		return asItems(graph);
	};
	const graph = validGraph();
	const study = graph.find((entry) => entry.id === 'study');
	const classOf = (after) => classifyChange(before, after).class;
	assert.equal(classOf(before), 'none');
	assert.equal(classOf(withEntry({ ...study, id: 'new-study' })), 'additive');
	assert.equal(classOf(edited('study', (e) => (e.quantity.value = 9))), 'editing');
	assert.equal(classOf(before.filter((item) => item.entry.id !== 'question')), 'editing');
	assert.equal(classOf([...before, { path: 'knowledge/retired/x.json', text: '{}', entry: {} }]), 'editing');
	assert.equal(classOf(edited('assessed', (e) => (e.quantity.value = 9))), 'protected');
	assert.equal(classOf(before.filter((item) => item.entry.id !== 'assessed')), 'protected');
	assert.equal(classOf(edited('report-a', (e) => (e.kind = 'report'))), 'protected', 'the source of an assessed claim');
	// Only new files, but the assessed value would be shown as superseded.
	assert.equal(classOf(withEntry({ ...study, id: 'new-study', updates: ['assessed'] })), 'protected');
	assert.equal(classOf(withEntry({ ...graph[2], id: 'new-report', kind: 'assessment-report', supersedes: ['report-a'] })), 'protected');
	assert.deepEqual(unretiredIds(before, before.slice(1)), ['report-a']);
});

test('the impact report finds what a new claim reaches and contrasts with', () => {
	const before = validGraph().filter((entry) => entry.id !== 'study');
	const impact = compareEntries(before, validGraph());
	assert.deepEqual(impact.added.map((item) => item.id), ['study']);
	assert.deepEqual(impact.quantities, []);
	const [claim] = impact.claims;
	assert.deepEqual(claim.reaches.Concept.map((item) => item.id), ['sensitivity']);
	assert.deepEqual(claim.reaches.OpenQuestion.map((item) => item.id), ['question'], 'two links away, through the concept');
	assert.equal(claim.contrasts_with[0].value, '3 K; 2 to 4 K (likely range)');
	assert.equal(claim.sources[0].label, 'Peer-reviewed article');
	const other = { ...validGraph().find((entry) => entry.id === 'study'), id: 'elsewhere', about: ['temperature'], contrasts_with: undefined };
	const unrelated = compareEntries(before, [...before, JSON.parse(JSON.stringify(other))]).claims[0];
	assert.deepEqual(Object.keys(unrelated.reaches), ['Variable', 'Model'], 'sharing a source with another claim connects nothing');
	const edited = validGraph();
	edited.find((entry) => entry.id === 'study').quantity.value = 4.5;
	const change = compareEntries(validGraph(), edited);
	assert.deepEqual(change.changed.map(({ id, fields }) => ({ id, fields })), [{ id: 'study', fields: ['quantity'] }]);
	assert.deepEqual(change.quantities.map(({ before: was, after, reason }) => [was, after, reason]), [['4 K', '4.5 K', 'edited']]);
	assert.match(impactMarkdown(change), /\| `study` \| 4 K \| 4\.5 K \| edited \|/);
});

test('text from an entry cannot act as Markdown', () => {
	assert.equal(escapeMarkdown('a | b * [x](y) <b> @team #12 & GH-7'), 'a \\| b \\* \\[x\\]\\(y\\) &lt;b&gt; @<!-- -->team \\#12 &amp; GH<!-- -->\\-7');
	assert.equal(escapeMarkdown('www.example.org'), 'www<!-- -->.example.org');
});

test('a local import becomes rows with provenance, and points at the shared graph by id', () => {
	const shared = validGraph();
	const local = [
		{ ...shared.find((entry) => entry.id === 'preprint'), id: 'my-preprint', doi: '10.1234/mine', is_preprint_of: undefined },
		{ ...shared.find((entry) => entry.id === 'study'), id: 'my-claim', supported_by: [{ source: 'my-preprint', locator: { page: '4' }, evidence_basis: 'full-text' }] }
	].map((entry) => JSON.parse(JSON.stringify(entry)));
	assert.deepEqual(validateEntries(local.map((entry) => ({ entry })), { reference: shared }), []);
	const provenance = { imported_at: '2027-01-01T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: false };
	const rows = toLibraryRows(local, provenance, { reference: shared, each: { 'my-claim': { user_confirmed: true } } });
	const [claim] = rows.nodes.Claim;
	assert.equal(claim.origin, 'local-import');
	assert.equal(claim.label, 'Imported by you, not reviewed by the project · Single study · Preprint, not peer reviewed');
	assert.deepEqual([claim.ref_about, claim.ref_contrasts_with, claim.ref_supported_by], [['sensitivity'], ['assessed'], undefined]);
	assert.deepEqual([claim.evidence_basis, claim.user_confirmed, rows.nodes.Source[0].evidence_basis, rows.nodes.Source[0].user_confirmed], ['full-text', true, 'abstract', false]);
	assert.equal(claim.entry_json, formatEntry(local[1]), 'an export loses nothing');
	assert.deepEqual(rows.relationships.map(({ from, type, to }) => `${from} ${type} ${to}`), ['Claim SUPPORTED_BY Source']);
	assert.equal(libraryLabel(local[0]), 'Imported by you, not reviewed by the project · Preprint, not peer reviewed');

	assert.throws(() => toLibraryRows([shared[0]], provenance, { reference: shared }), /needs an id of its own/);
	assert.throws(() => toLibraryRows(local, { ...provenance, text_sha256: 'x' }, { reference: shared }), /text_sha256/);
	assert.equal(provenanceProblems({}).length, 8);
	// The rules that protect the shared graph hold for a local import too.
	const bad = { ...local[1], updates: ['assessed'] };
	assert.deepEqual(validateEntries([{ entry: local[0] }, { entry: bad }], { reference: shared }).map((problem) => problem.rule), ['assessed-protected']);
	assert.deepEqual(validateEntries([{ entry: { ...local[0], doi: '10.1234/paper' } }], { reference: shared }).map((problem) => problem.rule), ['doi-duplicate']);
});

test('known items list ids, DOIs and search terms', () => {
	const known = knownItems(validGraph());
	assert.equal(known.ids.length, validGraph().length);
	assert.equal(known.dois['10.1234/paper'], 'paper');
	assert.deepEqual(known.terms.find((item) => item.id === 'sensitivity').terms, ['Sensitivity', 'S']);
	assert.equal(known.sources.find((item) => item.id === 'code').version, '1.2');
});

test('the JSON Schema covers every type and matches the committed file', () => {
	const schema = jsonSchema();
	assert.deepEqual(Object.keys(schema.$defs), Object.keys(TYPES));
	assert.deepEqual(JSON.parse(readFileSync(join(coreDir, '..', 'schema', 'entry.schema.json'), 'utf8')), schema);
});
