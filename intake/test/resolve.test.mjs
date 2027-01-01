import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { classify, describe, isOpenLicence, mayStoreQuote, readDoi, readLicence, resolve } from '../core/index.mjs';
import { DOI, TODAY, TITLE, crossref, fakeHost, hostileDois, known } from './cases.mjs';

const fixture = (name) => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));
const io = (records, more) => ({ ...fakeHost({ records }), today: TODAY, known: [], ...more });
const code = (expected) => (error) => error.code === expected;

test('hostile input is no DOI, and no message repeats it', async () => {
	for (const input of hostileDois) {
		assert.throws(() => readDoi(input), (error) => error.code === 'bad-doi' && (typeof input !== 'string' || input.trim().length < 9 || !error.message.includes(input)), JSON.stringify(input));
		const host = io({});
		await assert.rejects(resolve(input, host), code('bad-doi'));
		assert.deepEqual(host.asked, [], 'nothing is sent anywhere');
	}
});

test('a percent sign that is part of a DOI stays one in every address', async () => {
	const host = io({});
	await assert.rejects(resolve('10.1234/a%0Ab', host), code('no-metadata'));
	for (const url of host.asked) assert.match(url, /a%250ab/);
});

test('a source of the graph stops the run in any spelling, before any request', async () => {
	for (const input of ['10.1234/paper', 'https://doi.org/10.1234/PAPER/', '<https://doi.org/10.1234/paper>', 'doi:10.1234/paper.']) {
		const host = io({}, { known: known() });
		assert.deepEqual(await resolve(input, host), { status: 'known', doi: '10.1234/paper', id: 'paper' });
		assert.deepEqual(host.asked, []);
	}
});

test('a journal article as Crossref records it', async () => {
	const record = await describe('10.5194/essd-18-3889-2026', io({ 'api.crossref.org': fixture('crossref-article'), 'api.openalex.org': fixture('openalex-article') }));
	assert.deepEqual([record.kind, record.peer_reviewed, record.year, record.date, record.licence, record.open_access], ['journal-article', 'yes', 2026, '2026-06-11', 'CC-BY-4.0', 'open']);
	assert.match(record.peer_review_basis, /5 published referee reports/);
	assert.equal(record.title, 'Indicators of Global Climate Change 2025: annual update of key indicators of the state of the climate system and human influence');
	assert.deepEqual(record.relations.preprints, ['10.5194/essd-2026-287']);
	assert.equal(record.locations[0].url, 'https://essd.copernicus.org/articles/18/3889/2026/');
	assert.equal(record.retraction, null);
});

test('a preprint leads to the version that was published', async () => {
	const records = { '10.5194/essd-2026-287': fixture('crossref-preprint'), 'works/10.5194/essd-18-3889-2026': fixture('crossref-article') };
	const found = await resolve('10.5194/essd-2026-287', io(records));
	assert.deepEqual([found.status, found.doi, found.record.kind, found.preprint.doi, found.preprint.kind, found.preprint.peer_reviewed], ['new', '10.5194/essd-18-3889-2026', 'journal-article', '10.5194/essd-2026-287', 'preprint', 'no']);
	const there = { ...known()[2], id: 'there', doi: '10.5194/essd-18-3889-2026' };
	assert.deepEqual((({ status, id }) => ({ status, id }))(await resolve('10.5194/essd-2026-287', io(records, { known: [there] }))), { status: 'known', id: 'there' });
});

test('a preprint at DataCite has the date of the version that is read', async () => {
	const { record } = await resolve('10.48550/arXiv.2608.07356', io({ 'api.datacite.org': fixture('datacite-preprint') }));
	assert.deepEqual([record.kind, record.peer_reviewed, record.date, record.revised, record.licence], ['preprint', 'no', '2026-08-07', '2026-12-06', 'arXiv non-exclusive licence']);
	assert.deepEqual(record.locations.map(({ url }) => url), ['https://arxiv.org/html/2608.07356', 'https://arxiv.org/pdf/2608.07356']);
	assert.equal(mayStoreQuote(record.licence), false);
});

test('a dataset has a version, and no text to fetch', async () => {
	const record = await describe('10.5281/zenodo.23208444', io({ 'api.datacite.org': fixture('datacite-dataset') }));
	assert.deepEqual([record.kind, record.peer_reviewed, record.version, record.licence, record.locations], ['dataset', 'unknown', '1.6.1', 'CC-BY-4.0', []]);
	assert.match(record.abstract, /RCMIP3/);
});

test('a retracted work ends the run, whoever says so', async () => {
	const found = await resolve('10.1016/j.crm.2025.100703', io({ 'api.crossref.org': fixture('crossref-retracted'), 'api.openalex.org': fixture('openalex-retracted') }));
	assert.equal(found.status, 'retracted');
	assert.equal(found.record.retraction.by, 'Retraction Watch');
	const by = async (records) => (await resolve(DOI, io(records))).record.retraction?.by;
	assert.equal(await by({ 'api.crossref.org': crossref(), 'api.openalex.org': { is_retracted: true } }), 'OpenAlex');
	assert.equal(await by({ 'api.crossref.org': crossref({ title: [`RETRACTED: ${TITLE}`] }) }), 'its title');
	assert.equal((await resolve(DOI, io({ 'api.crossref.org': crossref({ 'update-to': [{ type: 'retraction', DOI: '10.1234/other' }] }) }))).status, 'notice');
	const worried = await resolve(DOI, io({ 'api.crossref.org': crossref({ 'updated-by': [{ type: 'expression_of_concern', DOI: '10.1234/eoc', updated: { 'date-parts': [[2026, 9, 1]] } }] }) }));
	assert.deepEqual([worried.status, worried.record.corrections[0].concern], ['new', true]);
});

test('the kind comes from the registry and a reviewed list, and doubt makes it weaker', async () => {
	const assessment = await describe('10.1017/9781009157896', io({ 'api.crossref.org': fixture('crossref-assessment') }));
	assert.equal(assessment.kind, 'assessment-report');
	assert.equal((await describe('10.3386/w33450', io({ 'api.crossref.org': fixture('crossref-working-paper') }))).kind !== 'assessment-report', true);
	const kind = (facts) => classify({ doi: DOI, registry: 'Crossref', title: TITLE, ...facts });
	const claimed = kind({ type: 'report', title: 'Sixth Assessment Report of Nobody' });
	assert.equal(claimed.kind, 'report');
	assert.ok(claimed.doubts.some((doubt) => doubt.includes('not on the reviewed list')));
	assert.deepEqual([kind({ type: 'journal-article' }).peer_reviewed, kind({ type: 'posted-content', subtype: 'preprint' }).peer_reviewed], ['unknown', 'no']);
	assert.equal(kind({ type: 'journal-article', container: 'Earth System Science Data Discussions' }).kind, 'preprint');
	assert.equal(kind({ type: 'posted-content', subtype: 'working_paper' }).kind, 'working-paper');
	const odd = kind({ type: 'peer-review' });
	assert.deepEqual([odd.kind, odd.peer_reviewed, odd.doubts.length], ['other', 'unknown', 1]);
	// A comment on another platform is no evidence of review.
	const commented = await describe(DOI, io({ 'api.crossref.org': crossref({ relation: { 'has-review': [{ 'id-type': 'doi', id: '10.9999/opinion' }] } }) }));
	assert.equal(commented.peer_reviewed, 'unknown');
});

test('registries are asked in turn, and failure is told from absence', async () => {
	const host = io({});
	await assert.rejects(describe(DOI, host), code('no-metadata'));
	assert.deepEqual(host.asked.map((url) => new URL(url).host), ['api.crossref.org', 'api.datacite.org', 'api.openalex.org']);
	await assert.rejects(describe(DOI, io({ 'api.crossref.org': 503 })), code('metadata-unavailable'));
	const without = await describe(DOI, io({ 'api.crossref.org': crossref(), 'api.openalex.org': 500 }));
	assert.match(without.notes.join(), /open index could not be asked/);
	const only = await describe(DOI, io({ 'api.openalex.org': { title: TITLE, type: 'article', publication_date: '2026-05-04', authorships: [{ author: { display_name: 'A. Author' } }] } }));
	assert.deepEqual([only.registry, only.peer_reviewed], ['OpenAlex', 'unknown']);
});

test('what a registry says is bounded and made plain', async () => {
	const at = (more) => describe(DOI, io({ 'api.crossref.org': crossref(more) }));
	await assert.rejects(at({ published: { 'date-parts': [[2199, 1, 1]] } }), code('no-metadata'));
	await assert.rejects(at({ title: ['x'.repeat(900)] }), code('no-metadata'));
	await assert.rejects(at({ author: [], publisher: undefined, 'container-title': [] }), code('no-metadata'));
	assert.equal((await at({ published: { 'date-parts': [[2027, 6, 1]] } })).date, '2027-01-01', 'an issue dated ahead does not date a claim ahead');
	assert.equal((await at({ title: ['The <i>CO</i><sub>2</sub>\u200b &amp;amp; <script>x()</script>heat\u202e'] })).title, 'The CO2 & heat');
	assert.equal((await at({ resource: { primary: { URL: 'javascript:alert(1)' } } })).url, `https://doi.org/${DOI}`);
});

test('licences', () => {
	assert.equal(readLicence({ url: 'http://creativecommons.org/licenses/by-nc/4.0/legalcode' }).licence, 'CC-BY-NC-4.0');
	assert.equal(readLicence({ url: 'https://www.elsevier.com/tdm/userlicense/1.0/' }).licence, 'publisher terms');
	assert.equal(readLicence({ id: 'apache-2.0' }).licence, 'Apache-2.0');
	assert.equal(readLicence({}), null);
	for (const [licence, open, quote] of [['CC-BY-4.0', true, true], ['CC-BY-SA-4.0', true, true], ['CC0-1.0', true, true], ['CC-BY-NC-4.0', false, false], ['CC-BY-ND-4.0', false, false], ['MIT', true, false], ['publisher terms', false, false], ['unknown', false, false]]) assert.deepEqual([isOpenLicence(licence), mayStoreQuote(licence)], [open, quote], licence);
});

test('a new version or an addendum is a work, a correction is a notice', async () => {
	const at = (type) => resolve(DOI, io({ 'api.crossref.org': crossref({ 'update-to': [{ type, DOI: '10.1234/earlier' }] }) }));
	for (const type of ['retraction', 'Erratum', 'correction', 'corrigendum', 'expression-of-concern', 'withdrawal', 'removal', 'partial_retraction', 'retration']) assert.equal((await at(type)).status, 'notice', type);
	for (const type of ['new_version', 'new_edition']) {
		const found = await at(type);
		assert.deepEqual([found.status, found.record.notes.some((note) => note.includes('10.1234/earlier'))], ['new', true], type);
	}
	const addendum = await at('addendum');
	assert.deepEqual([addendum.status, addendum.record.doubts.some((doubt) => doubt.includes('addendum'))], ['new', true]);
});

test('a withdrawal that only words tell of ends the run', async () => {
	const preprint = fixture('datacite-preprint');
	const at = (...descriptions) => resolve('10.48550/arXiv.2608.07356', io({ 'api.datacite.org': { data: { ...preprint.data, attributes: { ...preprint.data.attributes, descriptions } } } }));
	const abstract = { descriptionType: 'Abstract', description: 'We show an invented result.' };
	const comment = (description) => at(abstract, { descriptionType: 'Other', description });
	// The ways in which records of arXiv say it.
	for (const text of ['This paper has been withdrawn by the authors due to an error', 'Withdrawn by the author. Section 9 is wrong', 'arXiv admin note: This submission has been withdrawn because it does not meet the requirements', 'The authors have withdrawn this manuscript', '12 pages. Withdrawn due to a gap in the proof']) {
		const found = await comment(text);
		assert.deepEqual([found.status, found.record.retraction?.by], ['retracted', 'a comment in its DataCite record'], text);
	}
	// A part, or another paper, is withdrawn: for a person to read.
	for (const text of ['Two claims of v2 withdrawn. 23 pages', 'The results of v1 are withdrawn', 'Withdrawn by mistake and now restored', 'Merges the companion paper (now withdrawn)']) {
		const found = await comment(text);
		assert.deepEqual([found.status, found.record.doubts.some((doubt) => doubt.includes('something withdrawn'))], ['new', true], text);
	}
	assert.equal((await comment('23 pages, 8 figures')).record.doubts.length, 0);
	assert.equal((await at({ ...abstract, description: 'The paper has been withdrawn by the author.' })).status, 'retracted');
	assert.equal((await at({ ...abstract, description: 'We ask what happens when consent is withdrawn by a patient.' })).status, 'new');
	assert.equal((await resolve(DOI, io({ 'api.crossref.org': crossref({ title: [`[WITHDRAWN] ${TITLE}`] }) }))).status, 'retracted');
});

test('a journal is known by its publisher\'s prefix and not by a name anyone can type', async () => {
	const container = 'Journal of Invented Results';
	const reviewed = { ...known()[2], type: 'Source', id: 'known', kind: 'journal-article', container, doi: '10.1234/known', peer_reviewed: 'yes', peer_review_basis: 'The journal describes a review of every paper.' };
	const kind = (facts) => classify({ doi: DOI, registry: 'Crossref', title: TITLE, type: 'journal-article', container, ...facts }, [reviewed]).peer_reviewed;
	assert.equal(kind({}), 'yes');
	assert.equal(kind({ doi: '10.9999/spoof' }), 'unknown');
	assert.equal(kind({ registry: 'DataCite', type: 'JournalArticle' }), 'unknown');
});
