import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, doiUrl, findDois, isoWeek, normaliseDoi, zenodoRecord } from '../lib/ids.mjs';

test('normaliseDoi accepts the usual spellings and nothing that could be a command', () => {
  assert.equal(normaliseDoi('https://doi.org/10.5194/GMD-17-8569-2024'), '10.5194/gmd-17-8569-2024');
  assert.equal(normaliseDoi('doi: 10.59117/20.500.11822/50038'), '10.59117/20.500.11822/50038');
  for (const bad of ['10.1234/a b', '10.1234/a\nb', '10.1234/$(id)', '10.1234/a;b`c`', '10.1234/--flag', '10.1234/<x>', 'x10.1234/a', '', null]) assert.equal(normaliseDoi(bad), null, String(bad));
});

test('a DOI a browser would resolve to another one is refused', () => {
  for (const bad of ['10.1234/x/../../10.1038/s41586-026-00001-1', '10.1234/x/./y', '10.1234/x/..']) assert.equal(normaliseDoi(bad), null, bad);
  for (const good of ['10.1234/x...y/z', '10.1234/a/.b', '10.1016/s0140-6736(05)17704-5']) assert.equal(new URL(doiUrl(normaliseDoi(good))).pathname, `/${good}`);
});

test('zenodoRecord reads DOIs and addresses', () => {
  assert.equal(zenodoRecord('10.5281/zenodo.10566813'), 10566813);
  assert.equal(zenodoRecord('https://zenodo.org/records/10566813/files/x.csv'), 10566813);
  assert.equal(zenodoRecord('https://example.org/10566813'), null);
});

test('findDois drops trailing punctuation', () => {
  assert.deepEqual(findDois('See https://doi.org/10.1038/s41597-022-01739-y. And (10.5194/essd-12-2959-2020).'), ['10.1038/s41597-022-01739-y', '10.5194/essd-12-2959-2020']);
});

test('compareVersions is numeric', () => {
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('v1.4', '1.4.0'), 0);
});

test('isoWeek follows ISO 8601 at the turn of the year', () => {
  assert.equal(isoWeek(new Date('2027-01-01T12:00:00Z')), '2026-W53');
  assert.equal(isoWeek(new Date('2027-01-04T00:00:00Z')), '2027-W01');
  assert.equal(isoWeek(new Date('2024-12-30T00:00:00Z')), '2025-W01');
});
