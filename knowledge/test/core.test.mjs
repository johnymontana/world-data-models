import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	RULES, TYPES, attribution, buildPack, classifyChange, compareEntries, doiUrl, escapeMarkdown, formatEntry, impactMarkdown, isDoi, jsonSchema, knownItems, libraryLabel,
	normaliseDoi, parseEntry, provenanceProblems, quantityText, sourceLabel, textProblem, toGraph, toLibraryRows, unretiredIds, validateEntries
} from '../core/index.mjs';
import { asItems, failingCases, fromReport, localPaper, prepareCase, validGraph, validManifests } from './cases.mjs';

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
	// What a pasted address or citation leaves behind is not part of the name, or a known paper looks new.
	for (const text of ['https://doi.org/10.5194/gmd-14-3007-2021/', '<https://doi.org/10.5194/gmd-14-3007-2021>', 'https://doi.org/10.5194/gmd-14-3007-2021>.', '<doi:10.5194/gmd-14-3007-2021>', '10.5194/gmd-14-3007-2021/.']) {
		assert.equal(normaliseDoi(text), '10.5194/gmd-14-3007-2021', text);
	}
	assert.equal(normaliseDoi('10.1234/a<b>'), '10.1234/a<b>', 'a bracket the DOI opened stays');
	for (const text of ['10.1234/abc/', '10.1234/abc>', '10.1234/abc.']) assert.equal(isDoi(text), false, `${text} could never be found again`);
	assert.equal(isDoi('10.1234/ABC'), false);
	assert.equal(doiUrl('10.1234/a<b>#c'), 'https://doi.org/10.1234/a%3Cb%3E%23c');
});

test('plain text may compare and use units, but not carry markup', () => {
	for (const text of ['Warming stays <2 °C & >1.5 °C', 'Fe2+ at 5% [90% range]', 'van der Œ’s “test”']) assert.equal(textProblem(text, 100), null, text);
	for (const text of ['<b>', 'a </p>', '<!-- x', 'a &lt; b', '&#64;x', '`x`', ' x', 'a  b', 'e\u0301', 'a\u200bb', 'x javascript:y', '\ud800']) assert.notEqual(textProblem(text, 100), null, JSON.stringify(text));
	// Nothing that is drawn as nothing, or that reorders what is around it: tag
	// characters, marks for right-to-left text, fillers, variation selectors.
	for (const code of [0xe0041, 0xe007f, 0x061c, 0x180e, 0x3164, 0xffa0, 0x115f, 0x1160, 0x034f, 0xfe0f, 0xe0100, 0x200d, 0x2062, 0x202e, 0x2066, 0xfeff, 0xad, 0xfff9, 0x2800, 0xe000, 0xfdd0]) {
		assert.match(textProblem(`a${String.fromCodePoint(code)}b`, 100) ?? 'accepted', /^contains /, `U+${code.toString(16)}`);
	}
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

test('a new assessed claim is for a person, with or without a link to an older one', () => {
	const graph = validGraph();
	const assessed = graph.find((entry) => entry.id === 'assessed');
	const report = graph.find((entry) => entry.id === 'report-a');
	const change = (...added) => classifyChange(asItems(graph), asItems([...graph, ...added]));
	assert.equal(change({ ...assessed, id: 'rival', quantity: { value: 9, unit: 'K' } }).class, 'protected', 'cites the existing report, updates nothing');
	assert.equal(change({ ...fromReport('observation'), id: 'rival' }).class, 'protected', 'the same under another basis');
	assert.equal(change({ ...report, id: 'report-c', doi: '10.1234/report-c', supersedes: undefined }).class, 'protected', 'a paper that calls itself an assessment report');
	assert.equal(change({ ...graph.find((entry) => entry.id === 'study'), id: 'study-2' }).class, 'additive');
});

test('a date may be tomorrow, for whoever is already there, and no later', () => {
	const rules = (edit) => validateEntries(asItems(validGraph().map((entry) => (entry.id === 'paper' ? { ...entry, ...edit } : entry))), { manifests: validManifests(), today: '2027-01-01' }).map((problem) => problem.rule);
	assert.deepEqual(rules({ as_of: '2027-01-02', year: 2028 }), []);
	assert.deepEqual(rules({ as_of: '2027-01-03' }), ['future']);
	assert.deepEqual(validateEntries(asItems(validGraph().map((entry) => ({ ...entry, ...(entry.as_of && { as_of: '2099-01-01' }) }))), { manifests: validManifests() }), [], 'not checked unless the caller says what day it is');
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

test('the manifest credits every source and says how to find it', async () => {
	const graph = validGraph();
	Object.assign(graph.find((entry) => entry.id === 'paper'), { url: 'https://example.org/paper', container: 'A Journal' });
	const { manifest } = await buildPack(graph);
	assert.equal(manifest.sources.length, graph.filter((entry) => entry.type === 'Source').length);
	for (const source of manifest.sources) {
		assert.ok(source.url && source.licence && source.attribution && (source.doi || source.revision), JSON.stringify(source));
	}
	const paper = manifest.sources.find((source) => source.name === 'Title of paper');
	assert.deepEqual([paper.url, paper.doi, paper.attribution], ['https://example.org/paper', '10.1234/paper', 'A. Author (2024). Title of paper. A Journal. https://doi.org/10.1234/paper']);
	assert.equal(manifest.sources.find((source) => source.name === 'Title of code').attribution, 'A. Author (2024). Title of code. Version 1.2. https://example.org/code');
	const many = { ...graph.find((entry) => entry.id === 'paper'), authors: Array.from({ length: 12 }, (_, i) => `N${i}`) };
	assert.match(attribution(many), /^N0, N1, .*N9, et al\. \(2024\)/);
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
	// The report's own statement, whatever basis its author gave it.
	for (const basis of ['observation', 'synthesis', 'model-result']) {
		const withReport = [...before, ...asItems([fromReport(basis)])];
		assert.equal(classifyChange(withReport, [...withReport, ...asItems([{ ...study, id: 'new-study', updates: ['observed'] }])]).class, 'protected', basis);
	}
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
	assert.deepEqual(claim.reaches.Experiment?.map((item) => item.id), ['try-it']);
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

test('a later report may update what an earlier one states, whatever its basis', () => {
	const next = { ...fromReport('observation'), id: 'observed-b', updates: ['observed'] };
	next.supported_by = [{ ...next.supported_by[0], source: 'report-b' }];
	assert.deepEqual(validateEntries(asItems([...validGraph(), fromReport('observation'), next]), { manifests: validManifests() }), []);
});

test('a value that is for other years, another baseline or other conditions is a changed value', () => {
	const withQuantity = (context) => {
		const graph = validGraph();
		Object.assign(graph.find((entry) => entry.id === 'assessed').quantity, { baseline: '1850-1900', period: '2081-2100', conditions: 'CO2 doubled', ...context });
		return graph;
	};
	const was = '3 K; 2 to 4 K (likely range) · relative to 1850-1900; for 2081-2100; CO2 doubled';
	for (const [context, after] of [
		[{ baseline: '1995-2014' }, '3 K; 2 to 4 K (likely range) · relative to 1995-2014; for 2081-2100; CO2 doubled'],
		[{ period: '2041-2060' }, '3 K; 2 to 4 K (likely range) · relative to 1850-1900; for 2041-2060; CO2 doubled'],
		[{ conditions: 'CO2 quadrupled' }, '3 K; 2 to 4 K (likely range) · relative to 1850-1900; for 2081-2100; CO2 quadrupled']
	]) {
		const impact = compareEntries(withQuantity({}), withQuantity(context));
		assert.deepEqual(impact.quantities.map((row) => [row.id, row.reason, row.before, row.after]), [['assessed', 'edited', was, after]]);
		assert.match(impactMarkdown(impact), /1 displayed value changes/);
	}
	const added = compareEntries([], withQuantity({}));
	assert.equal(added.claims.find((claim) => claim.id === 'assessed').value, was, 'a new claim shows its baseline too');
});

test('a report says only what was compared', () => {
	const impact = compareEntries([], []);
	const change = { class: 'additive', added: [], changed: [], removed: [], reasons: [] };
	assert.match(impactMarkdown(impact, { change }), /Files other than entries were not compared/);
	assert.match(impactMarkdown(impact, { change: { ...change, format_files: [], other_files: [] } }), /no existing file is touched/);
	const other = impactMarkdown(impact, { change: { ...change, class: 'editing', format_files: ['knowledge/core/x.mjs'], other_files: ['a\n# b'] } });
	assert.match(other, /- File of the format or its tools: knowledge\/core\/x\.mjs/);
	assert.doesNotMatch(other, /^# b/m);
});

test('text from an entry cannot act as Markdown', () => {
	assert.equal(escapeMarkdown('a | b * [x](y) <b> @team #12 & GH-7'), 'a \\| b \\* \\[x\\]\\(y\\) &lt;b&gt; @<!-- -->team \\#12 &amp; GH<!-- -->\\-7');
	assert.equal(escapeMarkdown('www.example.org'), 'www<!-- -->.example.org');
	assert.equal(escapeMarkdown('Closes https://example.org/x/issues/5'), 'Closes https:<!-- -->//example.org/x/issues/5');
});

test('a local import becomes rows with provenance, and points at the shared graph by id', () => {
	const shared = validGraph();
	const local = [
		{ ...shared.find((entry) => entry.id === 'preprint'), id: 'my-preprint', doi: '10.1234/mine', is_preprint_of: undefined },
		{ ...shared.find((entry) => entry.id === 'study'), id: 'my-claim', supported_by: [{ source: 'my-preprint', locator: { page: '4' }, evidence_basis: 'full-text' }] }
	].map((entry) => JSON.parse(JSON.stringify(entry)));
	assert.deepEqual(validateEntries(local.map((entry) => ({ entry })), { reference: shared, local: { source: 'my-preprint', library: [] } }), []);
	const provenance = { source_id: 'my-preprint', imported_at: '2027-01-01T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: false };
	const rows = toLibraryRows(local, provenance, { reference: shared, library: [], each: { 'my-claim': { user_confirmed: true } } });
	const [claim] = rows.nodes.Claim;
	assert.equal(claim.origin, 'local-import');
	assert.equal(claim.label, 'Imported by you, not reviewed by the project · Single study · Preprint, not peer reviewed');
	assert.deepEqual([claim.ref_about, claim.ref_contrasts_with, claim.ref_supported_by], [['sensitivity'], ['assessed'], undefined]);
	assert.deepEqual([claim.evidence_basis, claim.user_confirmed, rows.nodes.Source[0].evidence_basis, rows.nodes.Source[0].user_confirmed], ['full-text', true, 'abstract', false]);
	assert.equal(claim.entry_json, formatEntry(local[1]), 'an export loses nothing');
	assert.deepEqual(rows.relationships.map(({ from, type, to }) => `${from} ${type} ${to}`), ['Claim SUPPORTED_BY Source']);
	assert.equal(libraryLabel(local[0]), 'Imported by you, not reviewed by the project · Preprint, not peer reviewed');

	assert.throws(() => toLibraryRows([...local, shared[0]], provenance, { reference: shared, library: [] }), /is already the id of a Source/);
	assert.throws(() => toLibraryRows(local, { ...provenance, text_sha256: 'x' }, { reference: shared, library: [] }), /text_sha256/);
	assert.equal(provenanceProblems({}).length, 9);
	// Who checked is said only if it was another provider.
	assert.deepEqual(provenanceProblems(provenance), []);
	assert.ok(!('check_provider' in claim) && !('check_model' in claim));
	const crossed = { ...provenance, check_provider: 'anthropic', check_model: 'another-model' };
	assert.deepEqual(provenanceProblems(crossed), []);
	const same = { ...crossed, check_provider: provenance.provider };
	assert.deepEqual(provenanceProblems(same), ['check_provider must differ from provider']);
	assert.throws(() => toLibraryRows(local, same, { reference: shared, library: [] }), /check_provider must differ from provider/);
	for (const node of Object.values(toLibraryRows(local, crossed, { reference: shared, library: [] }).nodes).flat()) assert.deepEqual([node.provider, node.model, node.check_provider, node.check_model], ['openai', 'a-model', 'anthropic', 'another-model']);
	for (const name of ['other', 'file', 'constructor', '', null, 7]) assert.match(provenanceProblems({ ...crossed, check_provider: name }).join(), /^check_provider must be left out or one of: anthropic, openai$/, String(name));
	assert.match(provenanceProblems({ ...crossed, check_model: 'two\nlines' }).join(), /^check_model must/);
	assert.match(provenanceProblems({ ...provenance, check_model: 'another-model' }).join(), /given together/);
	assert.match(provenanceProblems({ ...provenance, check_provider: 'anthropic' }).join(), /given together/);
	assert.throws(() => toLibraryRows(local, { ...crossed, check_provider: 'other' }, { reference: shared, library: [] }), /check_provider/);
	// The rules that protect the shared graph hold for a local import too.
	const bad = { ...local[1], updates: ['assessed'] };
	assert.deepEqual(validateEntries([{ entry: local[0] }, { entry: bad }], { reference: shared }).map((problem) => problem.rule), ['assessed-protected']);
	assert.deepEqual(validateEntries([{ entry: { ...local[0], doi: '10.1234/paper' } }], { reference: shared }).map((problem) => problem.rule), ['doi-duplicate']);
});

test('a second import sees the first', () => {
	const shared = validGraph();
	const [paper, first] = localPaper();
	const provenance = { source_id: 'next', imported_at: '2027-01-02T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'b'.repeat(64), check_result: 'passed', user_confirmed: true };
	const next = [{ ...paper, id: 'next', doi: '10.1234/next' }, { ...first, id: 'next-claim', supported_by: [{ ...first.supported_by[0], source: 'next' }], updates: ['mine-claim'] }];
	const library = [paper, first];

	// A link to an earlier local entry stays in the store; one to the shared graph is an id.
	const rows = toLibraryRows(next, provenance, { reference: shared, library });
	const claim = rows.nodes.Claim[0];
	assert.deepEqual([claim.ref_updates, claim.ref_contrasts_with, claim.source_id], [undefined, ['assessed'], 'next']);
	assert.deepEqual(rows.relationships.find((group) => group.type === 'UPDATES'), { from: 'Claim', type: 'UPDATES', to: 'Claim', rows: [{ a: 'next-claim', b: 'mine-claim', p: {} }] });
	assert.deepEqual([rows.nodes.Claim.length, rows.nodes.Source.length], [1, 1], 'no new rows for what is there');
	assert.deepEqual(rows.statuses, [{ key: 'mine-claim', status: 'superseded' }]);

	// Another paper under the same id is refused and does not overwrite the first.
	assert.throws(() => toLibraryRows([{ ...paper, doi: '10.1234/second' }], { ...provenance, source_id: 'mine' }, { reference: shared, library }), /already the id of a Source/);
	assert.throws(() => toLibraryRows(next, provenance, { reference: shared }), /`library` are required/);

	// The same paper again replaces what it made before.
	const again = toLibraryRows([paper, { ...first, id: 'mine-better' }], { ...provenance, source_id: 'mine' }, { reference: shared, library, replaces: ['mine', 'mine-claim'] });
	assert.deepEqual([again.remove, again.statuses], [['mine-claim'], []]);

	// A local claim cannot borrow the shared report's authority.
	const borrowed = { ...next[1], basis: 'assessed', supported_by: [{ ...first.supported_by[0], source: 'report-a' }], updates: ['assessed'] };
	assert.throws(() => toLibraryRows([next[0], borrowed], provenance, { reference: shared, library }), /assessed-protected.*import-source|import-source.*assessed-protected/);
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
