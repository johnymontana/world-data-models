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

test('a channel that lost its baseline fails instead of staying silent', () => {
  assert.throws(() => series('igcc-paper', 'crossref-bams.json'), /no longer finds the 2025 edition/);
  assert.throws(() => c.parseDataciteSeries({ data: [] }, { ...entries['gcb-data'].check, baseline: { edition: 2026 } }), /no longer finds/);
  assert.throws(() => c.parseCrossrefPrefix({ items: [] }, { ...entries['ipcc-reports'].check, baseline: { date: '2026-01-01' } }), /no DOI matches/);
  assert.throws(() => c.parseFeed('<html></html>'), /no entries/);
  assert.throws(() => c.parseVersionFile('<html>', { ...entries['natural-earth-version'].check, baseline: { version: '5.1.2' } }), /no longer holds/);
});

test('IPCC registrations: workshop reports, parts and WMO reports are left out', () => {
  const { check } = entries['ipcc-reports'];
  const { message } = json('crossref-ipcc.json');
  assert.deepEqual(c.parseCrossrefPrefix(message, { ...check, baseline: { date: '2026-01-01' } }).items, []);
  const report = { DOI: '10.59327/IPCC/AR7-TEST', type: 'report', title: ['Climate Change and Cities'], created: { 'date-time': '2027-03-20T00:00:00Z' } };
  const { items } = c.parseCrossrefPrefix({ items: [report, { ...report, DOI: '10.59327/IPCC/AR7-TEST.001', type: 'report-component' }, ...message.items] }, { ...check, baseline: { date: '2026-12-31' } });
  assert.deepEqual(items.map(({ doi }) => doi), ['10.59327/ipcc/ar7-test']);
});

test('DOI status: correction and retraction once each, and never started as papers', () => {
  const { items } = c.parseCrossrefStatus(json('crossref-status-retracted.json').message);
  assert.deepEqual(items.map(({ version, doi, intake }) => [version, doi, intake]), [
    ['correction', '10.1038/s41586-024-07732-2', false],
    ['retraction', '10.1038/s41586-025-09726-0', false]
  ]);
  assert.equal(c.parseCrossrefStatus(json('crossref-status-retracted.json').message, { known: ['10.1038/s41586-024-07732-2'] }).items.length, 1);
  assert.deepEqual(c.parseCrossrefStatus(json('crossref-status-clean.json').message).items, []);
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
  const parse = (xml) => c.parseNewsFeed(xml, { ...check, baseline: { date: '2026-01-01' } }).items;
  assert.deepEqual(parse(feed), []);
  const extra = (title, link) => feed.replace('<item>', `<item><title>${title}</title><link>${link}</link><pubDate>Fri, 19 Mar 2027 09:00:00 +0000</pubDate></item><item>`);
  const [ours] = parse(extra('IPCC approves Special Report on Climate Change and Cities', 'https://www.ipcc.ch/2027/03/19/cities/'));
  assert.equal(ours.url, 'https://www.ipcc.ch/2027/03/19/cities/');
  const [moved] = parse(extra('Summary for Policymakers of the report approved', 'https://elsewhere.example/x'));
  assert.equal(moved.url, check.url);
});

test('version file: a pre-release is not news, a final release is', () => {
  const { check, baseline, title } = entries['natural-earth-version'];
  assert.equal(text('natural-earth-VERSION.txt').trim(), '5.2.0-pre');
  assert.deepEqual(c.parseVersionFile(text('natural-earth-VERSION.txt'), { ...check, title, baseline }).items, []);
  assert.equal(c.parseVersionFile('5.2.0 \n', { ...check, title, baseline }).items[0].version, '5.2.0');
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
