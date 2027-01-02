import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNpmPackage } from '../lib/checkers.mjs';
import { run } from '../lib/run.mjs';
import { config, fakeClient } from './helpers.mjs';

const wasm = '@relate/relate-wasm';
const spatial = '@johnymontana/spatially-relate';
const { dependencies } = config('../../app/package.json');
const pins = { 'relate-wasm': dependencies[wasm], 'relate-db': dependencies[wasm], 'spatially-relate': dependencies[spatial] };
const older = { 'relate-wasm': '1.6.0', 'relate-db': '1.6.0', 'spatially-relate': '0.5.0' };
const entries = config('watchlist.json').entries.filter(({ id }) => Object.hasOwn(pins, id));

test('the watch follows both engine packages and the separately pinned spatial library', () => {
  assert.deepEqual(Object.fromEntries(entries.map(({ id, check }) => [id, check])), {
    'relate-wasm': { type: 'npm', package: wasm },
    'relate-db': { type: 'pypi-feed', project: 'relate-db' },
    'spatially-relate': { type: 'npm', package: spatial }
  });
  assert.deepEqual(Object.fromEntries(entries.map(({ id, baseline }) => [id, baseline.version])), pins);
  for (const entry of entries) assert.equal(entry.class, 'used');
});

test('npm compares final versions numerically, even when latest is a preview', () => {
  const record = {
    name: wasm,
    'dist-tags': { latest: '2.0.0-rc.1' },
    versions: { '1.9.0': {}, '2.0.0-rc.1': {}, '1.10.0': { license: 'Apache-2.0' }, '1.8.0': {} },
    time: { '1.10.0': '2027-01-02T10:00:00Z' }
  };
  const { current, items } = parseNpmPackage(record, { package: wasm, baseline: { version: '1.8.0' } });
  assert.equal(current, '1.10.0');
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://www.npmjs.com/package/@relate/relate-wasm/v/1.10.0');
  assert.equal(items[0].date, '2027-01-02');
  assert.equal(items[0].licence, 'Apache-2.0');
});

test('npm rejects a different package, missing releases or a missing baseline', () => {
  const parse = (record) => parseNpmPackage(record, { package: wasm, baseline: { version: '1.7.0' } });
  assert.throws(() => parse({ name: spatial, versions: { '1.7.0': {} } }), /another package/);
  assert.throws(() => parse({ name: wasm }), /no longer lists/);
  assert.throws(() => parse({ name: wasm, versions: { '1.6.0': {} } }), /no longer lists/);
});

// Synthetic registry responses. Even a misspelled URL only reaches the fake client.
async function dryRun(sources) {
  const npm = (name, id) => ({ name, versions: { [older[id]]: {}, [pins[id]]: {}, '99.0.0-beta.1': {} } });
  const releases = ['99.0.0rc1', pins['relate-db'], older['relate-db']].map((version) => `<item><title>${version}</title></item>`);
  const client = fakeClient([
    ['https://registry.npmjs.org/@relate%2Frelate-wasm', npm(wasm, 'relate-wasm')],
    ['https://registry.npmjs.org/@johnymontana%2Fspatially-relate', npm(spatial, 'spatially-relate')],
    ['https://pypi.org/rss/project/relate-db/releases.xml', `<rss><channel>${releases.join('')}</channel></rss>`]
  ]);
  const report = await run({
    watchlist: { entries: sources, manual: [] }, manifests: [], parts: ['watch'],
    client, github: null, dryRun: true, now: new Date('2027-01-05T04:41:00Z')
  });
  assert.deepEqual(report.failures, []);
  assert.equal(report.checked.length, 3);
  return report;
}

test('Relate dry run finds nothing when the pins are the newest final releases', async () => {
  const report = await dryRun(entries);
  assert.deepEqual(report.actions, []);
  assert.match(report.summary, /3 sources checked, 0 failures, 0 new items/);
});

test('lowering only the browser baseline reports one item and leaves the wheel alone', async () => {
  const sources = structuredClone(entries);
  sources.find(({ id }) => id === 'relate-wasm').baseline = { version: older['relate-wasm'] };
  const report = await dryRun(sources);
  assert.deepEqual(report.actions.map(({ entry }) => entry.id), ['relate-wasm']);
});

test('Relate dry run reports one release per package with an older baseline', async () => {
  const report = await dryRun(entries.map((entry) => ({ ...entry, baseline: { version: older[entry.id] } })));
  assert.deepEqual(Object.fromEntries(report.actions.map(({ entry, item }) => [entry.id, item.version])), pins);
  assert.match(report.summary, /3 sources checked, 0 failures, 3 new items/);
  for (const { entry, item, outcome } of report.actions) {
    assert.equal(item.url, entries.find(({ id }) => id === entry.id).baseline.url);
    assert.equal(item.doi, null);
    assert.match(outcome, /would open an issue/);
  }
});
