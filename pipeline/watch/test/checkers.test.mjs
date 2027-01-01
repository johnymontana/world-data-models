import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as c from '../lib/checkers.mjs';
import { config, fakeClient, json, text } from './helpers.mjs';

const entries = Object.fromEntries(config('watchlist.json').entries.map((entry) => [entry.id, entry]));

test('Zenodo: a newer record is found, the same record is not', () => {
  const latest = json('zenodo-fair-calibrate.json');
  const { items, concept } = c.parseZenodo(latest, entries['fair-calibrate'].baseline);
  assert.equal(concept, entries['fair-calibrate'].check.concept);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].version, items[0].doi, items[0].date, items[0].licence], ['1.6.1', '10.5281/zenodo.23208444', '2026-10-07', 'cc-by-4.0']);
  assert.equal(c.parseZenodo(latest, { record: 23208444 }).items.length, 0);
});

test('Zenodo: a manifest that names the whole series is compared by version', () => {
  const latest = json('zenodo-fair-calibrate.json');
  assert.equal(c.parseZenodo(latest, { record: 7112539, version: 'v1.6.1' }).items.length, 0);
  assert.equal(c.parseZenodo(latest, { record: 7112539, version: '1.4.1' }).items.length, 1);
  assert.equal(c.parseZenodo(latest, { record: 7112539 }).items.length, 0);
});

const series = (id, fixture, baseline) => c.parseCrossrefSeries(json(fixture).message, { ...entries[id].check, baseline: { ...entries[id].baseline, ...baseline } });

test('Crossref series: nothing newer than today, and last year finds this year', () => {
  for (const [id, fixture] of [['igcc-paper', 'crossref-igcc.json'], ['gcb-paper', 'crossref-gcb.json'], ['bams-state-of-climate', 'crossref-bams.json']]) assert.deepEqual(series(id, fixture).items, [], id);
  const [igcc] = series('igcc-paper', 'crossref-igcc.json', { edition: 2024 }).items;
  assert.equal(igcc.doi, '10.5194/essd-18-3889-2026');
  const [bams] = series('bams-state-of-climate', 'crossref-bams.json', { edition: 2024 }).items;
  assert.equal(bams.doi, '10.1175/2026bamsstateoftheclimate.1');
});

test('Crossref series: a preprint baseline is followed to the published paper', () => {
  const items = series('gcb-paper', 'crossref-gcb.json', { edition: 2025, stage: 'preprint' }).items;
  assert.deepEqual(items.map(({ doi, version }) => [doi, version]), [
    ['10.5194/essd-18-3211-2026', '2025 edition'],
    ['10.5194/essd-2026-895', '2026 edition (preprint)']
  ]);
});

test('Crossref series: only the named journal counts, and look-alikes are never started', () => {
  const { message } = json('crossref-igcc.json');
  const title = ['Indicators of Global Climate Change 2026: annual update'];
  const preprint = (DOI, day) => ({ DOI, type: 'posted-content', title, published: { 'date-parts': [[2027, 1, day]] } });
  const parse = (...extra) => c.parseCrossrefSeries({ items: [...extra, ...message.items] }, { ...entries['igcc-paper'].check, baseline: entries['igcc-paper'].baseline }).items;
  const alone = parse(preprint('10.5194/essd-2027-100', 1), preprint('10.5194/egusphere-2027-666', 4));
  assert.deepEqual(alone.map(({ doi, hold }) => [doi, hold]), [['10.5194/essd-2027-100', undefined]]);
  const two = parse(preprint('10.5194/essd-2027-100', 1), preprint('10.5194/essd-2027-666', 4));
  assert.deepEqual(two.map(({ doi }) => doi), ['10.5194/essd-2027-100', '10.5194/essd-2027-666']);
  assert.ok(two.every(({ hold }) => /2 works carry this title/.test(hold)));
});

test('IPCC volumes: each volume counts, also two of one year and one registered as an edited book', async () => {
  const entry = entries['ipcc-assessment-volumes'];
  const { message } = json('crossref-ipcc-volumes.json');
  const parse = (items, baseline) => c.parseCrossrefSeries({ items }, { ...entry.check, baseline: { ...entry.baseline, ...baseline } }).items;
  assert.deepEqual(parse(message.items), []);
  assert.deepEqual(parse(message.items, { edition: 2021, volumes: ['physical science'] }).map(({ doi, version }) => [doi, version]), [
    ['10.1017/9781009325844', '2022 edition, impacts'],
    ['10.1017/9781009157926', '2022 edition, mitigation']
  ]);
  assert.deepEqual(parse(message.items, { volumes: ['impacts'] }).map(({ doi }) => doi), ['10.1017/9781009157926'], 'a second volume of the baseline year');
  assert.throws(() => parse(message.items.filter(({ type }) => type !== 'edited-book')), /2022 edition \(mitigation\)/);
  const client = fakeClient([['api.crossref.org', { message }]]);
  await c.CHECKS['crossref-series'](entry, { client });
  assert.match(new URL(client.calls[0]).searchParams.get('filter'), /type:edited-book/);
});

test('a channel that lost its baseline fails instead of staying silent', () => {
  assert.throws(() => series('igcc-paper', 'crossref-bams.json'), /no longer finds the 2025 edition/);
  assert.throws(() => c.parseDataciteSeries({ data: [] }, { ...entries['gcb-data'].check, baseline: { edition: 2026 } }), /no longer finds/);
  assert.throws(() => c.parseCrossrefPrefix({ items: [] }, { ...entries['ipcc-reports'].check, baseline: entries['ipcc-reports'].baseline }), /no longer holds 10\.59327/);
  assert.throws(() => c.parseFeed('<html></html>'), /no entries/);
  const old = '<item><title>1.0.0</title><pubDate>Fri, 19 Mar 2021 09:00:00 +0000</pubDate></item>';
  assert.throws(() => c.parsePypiFeed(old, { project: 'fair', baseline: { version: '2.3.0' } }), /older than the 2\.3\.0/);
  const news = entries['ipcc-news'];
  const feed = text('ipcc-feed.xml');
  const parse = (xml) => c.parseNewsFeed(xml, { ...news.check, baseline: news.baseline });
  assert.deepEqual(parse(feed).items, []);
  assert.throws(() => parse(feed.replaceAll('pubDate', 'when')), /without a date/);
  assert.throws(() => parse(feed.replaceAll(/20\d\d (?=\d\d:)/g, '2020 ')), /nothing as recent as 2026-12-04/);
  assert.equal(c.parseFeed('<item><title>t</title><dc:date>2027-03-19T09:00:00Z</dc:date></item>')[0].date, '2027-03-19');
});

test('IPCC registrations: workshop reports, parts and WMO reports are left out', () => {
  const { check } = entries['ipcc-reports'];
  const { message } = json('crossref-ipcc.json');
  const { doi } = entries['ipcc-reports'].baseline;
  assert.deepEqual(c.parseCrossrefPrefix(message, { ...check, baseline: { date: '2026-01-01', doi } }).items, []);
  const report = { DOI: '10.59327/IPCC/AR7-TEST', type: 'report', title: ['Climate Change and Cities'], created: { 'date-time': '2027-03-20T00:00:00Z' } };
  const { items } = c.parseCrossrefPrefix({ items: [report, { ...report, DOI: '10.59327/IPCC/AR7-TEST.001', type: 'report-component' }, ...message.items] }, { ...check, baseline: { date: '2026-12-31', doi } });
  assert.deepEqual(items.map((item) => item.doi), ['10.59327/ipcc/ar7-test']);
});

test('DOI status: correction and retraction once each, and never started as papers', () => {
  const { items } = c.parseCrossrefStatus(json('crossref-status-retracted.json').message);
  assert.deepEqual(items.map(({ version, doi, intake }) => [version, doi, intake]), [
    ['retraction', '10.1038/s41586-025-09726-0', false],
    ['correction', '10.1038/s41586-024-07732-2', false]
  ]);
  assert.equal(c.parseCrossrefStatus(json('crossref-status-retracted.json').message, { known: [{ doi: '10.1038/s41586-024-07732-2', type: 'correction' }] }).items.length, 1);
  assert.deepEqual(c.parseCrossrefStatus(json('crossref-status-clean.json').message).items, []);
});

test('DOI status: one notice DOI with two types gives two items, the graver first', () => {
  const { message } = json('crossref-status-shared-notice.json');
  const { items } = c.parseCrossrefStatus(message);
  const shared = items.filter(({ doi }) => doi === '10.1016/j.frl.2026.111203');
  assert.deepEqual(shared.map(({ version }) => version), ['retraction', 'erratum']);
  assert.equal(new Set(items.map(({ key }) => key)).size, items.length);
  const known = [{ doi: '10.1016/j.frl.2026.111203', type: 'erratum' }];
  assert.ok(c.parseCrossrefStatus(message, { known }).items.some(({ doi, version }) => doi === known[0].doi && version === 'retraction'), 'ignoring the erratum keeps the retraction');
});

test("DOI status: a successor only another publisher claims waits for a person", () => {
  const work = (...targets) => ({ DOI: '10.5194/gmd-17-8569-2024', title: ['t'], relation: { 'is-replaced-by': targets.map(([id, by]) => ({ 'id-type': 'doi', id, 'asserted-by': by })) } });
  const holds = (...targets) => c.parseCrossrefStatus(work(...targets)).items.map(({ hold }) => Boolean(hold));
  assert.deepEqual(holds(['10.99999/other.paper', 'object']), [true]);
  assert.deepEqual(holds(['10.99999/other.paper', 'object'], ['10.99999/other.paper', 'subject']), [false]);
  assert.deepEqual(holds(['10.5194/gmd-20-1-2027', 'object']), [false]);
});

test('DOI status: an answer about another DOI, or about none, fails', async () => {
  const entry = entries['fair-model-paper'];
  const ask = (message) => c.CHECKS['doi-status'](entry, { client: fakeClient([['doiRA', [{ RA: 'Crossref' }]], ['api.crossref.org', { message }]]) });
  await assert.rejects(ask(json('crossref-status-clean.json').message), /another DOI/);
  await assert.rejects(ask({}), /another DOI/);
  assert.deepEqual((await ask({ ...json('crossref-status-clean.json').message, DOI: entry.check.doi })).items, []);
});

test('DOI status: a preprint leads to its published version', () => {
  const { items } = c.parseCrossrefStatus(json('crossref-status-preprint.json').message);
  assert.deepEqual(items.map(({ doi }) => doi), ['10.5194/essd-18-3211-2026']);
});

test('DataCite: editions by title, and citations are not new versions', () => {
  const { check } = entries['gcb-data'];
  const list = json('datacite-gcb.json');
  assert.deepEqual(c.parseDataciteSeries(list, { ...check, baseline: { edition: 2026 } }).items, []);
  const [item] = c.parseDataciteSeries(list, { ...check, baseline: { edition: 2025 } }).items;
  assert.deepEqual([item.doi, item.licence], ['10.18160/gcp-2026', 'cc-by-4.0']);
  const record = json('datacite-cmip6.json');
  assert.deepEqual(c.parseDataciteStatus(record).items, []);
  record.data.attributes.relatedIdentifiers.push({ relationType: 'IsObsoletedBy', relatedIdentifier: '10.22033/ESGF/CMIP6.9999' });
  assert.equal(c.parseDataciteStatus(record).items[0].doi, '10.22033/esgf/cmip6.9999');
});

test('PyPI feed: newest final release after the baseline', () => {
  const parse = (version) => c.parsePypiFeed(text('pypi-fair.xml'), { project: 'fair', baseline: { version } });
  assert.deepEqual(parse('2.3.0').items, []);
  assert.deepEqual(parse('2.2.5').items.map(({ version, date }) => [version, date]), [['2.3.0', '2026-12-30']]);
});

test('IPCC news: only announcements of finished reports, and only links on the same host', () => {
  const { check } = entries['ipcc-news'];
  const feed = text('ipcc-feed.xml');
  const parse = (xml) => c.parseNewsFeed(xml, { ...check, baseline: { date: '2026-01-01', newest: '2026-12-04' } }).items;
  assert.deepEqual(parse(feed), []);
  const extra = (title, link) => feed.replace('<item>', `<item><title>${title}</title><link>${link}</link><pubDate>Fri, 19 Mar 2027 09:00:00 +0000</pubDate></item><item>`);
  const [ours] = parse(extra('IPCC approves Special Report on Climate Change and Cities', 'https://www.ipcc.ch/2027/03/19/cities/'));
  assert.equal(ours.url, 'https://www.ipcc.ch/2027/03/19/cities/');
  const [moved] = parse(extra('Summary for Policymakers of the report approved', 'https://elsewhere.example/x'));
  assert.equal(moved.url, check.url);
});

test('git tags: a patch release is found whatever the main branch says, and a lost tag fails', () => {
  const entry = entries['natural-earth-version'];
  const parse = (refs, baseline = entry.baseline) => c.parseGitTags(refs, { ...entry.check, title: entry.title, baseline });
  const refs = text('natural-earth-refs.txt');
  assert.deepEqual(parse(refs).items, []);
  const [item] = parse(`${refs}003ef1890d9f152c896d250a77557a5751a93d494776 refs/tags/v5.1.3\n`).items;
  assert.deepEqual([item.version, item.url], ['5.1.3', 'https://github.com/nvkelso/natural-earth-vector/tree/v5.1.3']);
  assert.deepEqual(parse(`${refs}003ef1890d9f152c896d250a77557a5751a93d494776 refs/tags/v5.2.0-pre\n`).items, []);
  assert.throws(() => parse(refs.replace('v5.1.2', 'v0.0.1')), /no longer lists the tag v5\.1\.2/);
});

test('every basemap file the app ships has its published download watched', () => {
  const watched = Object.values(entries).flatMap(({ usedBy }) => usedBy).join();
  for (const file of ['ne_110m_land.geojson', 'ne_110m_coastline.geojson']) assert.ok(watched.includes(`app/static/basemap/${file}`), file);
});

test('files are compared by digest or validator', () => {
  const of = (value) => c.compareFile(value, { url: 'https://example.org/f', title: 'F', baseline: { value: 'aaa' } }, { method: 'sha256' });
  assert.deepEqual(of('aaa').items, []);
  assert.equal(of('bbb').items.length, 1);
  assert.throws(() => of(undefined), /sends no sha256/);
});

test('yearly page: present, absent, or not what we expect', () => {
  const { check } = entries['copernicus-highlights'];
  const page = { ok: true, status: 200, url: 'https://climate.copernicus.eu/global-climate-highlights-2025', text: text('copernicus-highlights-2025.html') };
  assert.equal(c.yearPage(page, 2025, check).version, '2025 edition');
  assert.equal(c.yearPage({ status: 404 }, 2026, check), null);
  assert.throws(() => c.yearPage(page, 2026, check), /not the expected one/);
});

test('yearly page: stops at the current year and needs the known page', async () => {
  const entry = entries['copernicus-highlights'];
  const html = (url) => `<title>Global Climate Highlights ${/\d{4}$/.exec(url)[0]} | Copernicus</title>`;
  const client = fakeClient([[/highlights-\d{4}$/, html]]);
  const { items } = await c.CHECKS['year-page'](entry, { client, now: new Date('2027-01-12T00:00:00Z') });
  assert.deepEqual(items.map(({ version }) => version), ['2026 edition', '2027 edition']);
  assert.equal(client.calls.length, 3);
});
