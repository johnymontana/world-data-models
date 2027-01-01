import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { collectSources, manifestSources } from '../lib/manifests.mjs';

const read = (path) => ({ path, manifest: JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')) });

test('finds sources in every manifest shape the repository uses', () => {
  const sources = collectSources(['packs/scenarios/manifest.json', 'app/static/packs/patterns/manifest.json', 'app/static/packs/atlas/manifest.json'].map(read));
  const dois = sources.map(({ doi }) => doi).filter(Boolean);
  assert.ok(dois.includes('10.5281/zenodo.10566813'));
  assert.ok(dois.includes('10.22033/esgf/cmip6.8597'));
  assert.ok(sources.some(({ url, doi }) => !doi && url === 'https://github.com/IPCC-WG1/Atlas'));
  assert.ok(!sources.some(({ url }) => /creativecommons|apache\.org/.test(url ?? '')), 'licence pages are not sources');
});

test('an address at doi.org or Zenodo counts as an identifier, and local paths are skipped', () => {
  const sources = manifestSources({ sources: [{ url: 'https://doi.org/10.1000/ABC' }, { url: 'https://zenodo.org/records/42' }, { url: 'docs/notes.md' }] }, 'm');
  assert.deepEqual(sources.map(({ doi }) => doi), ['10.1000/abc', '10.5281/zenodo.42']);
});
