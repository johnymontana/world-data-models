import { get } from 'svelte/store';
import { afterEach, expect, test, vi } from 'vitest';
import { packFacts } from '../lineage/pack-facts';
import { pageReader, pages, rememberScenarios, scenarioFiles, watchPack } from './usage';
import { sha256Hex, VerifiedPack, watchOpenedPacks } from './verified';

afterEach(() => {
	watchOpenedPacks();
	vi.unstubAllGlobals();
	pages.set(new Map());
});

const manifest = {
	pack: 'scenarios',
	files: [
		{ path: 'common', sha256: 'first', licence: 'CC0-1.0' },
		{ path: 'one', sha256: 'second', scenario: 'ssp119', licence: 'CC-BY-4.0' },
		{ path: 'two', sha256: 'third', scenario: 'ssp585', licence: 'CC-BY-SA-4.0' }
	]
};

test('a cached worker result uses the right files and the manifest of its own build', () => {
	rememberScenarios({ manifest, url: 'first', sha256: 'previous' });
	rememberScenarios({ manifest: { ...manifest, files: [] }, url: 'second', sha256: 'later' });
	expect(scenarioFiles('previous')!.files.map((f) => f.path)).toEqual(['common']);
	expect(scenarioFiles('previous', 'ssp585')!.files.map((f) => f.path)).toEqual(['common', 'two']);
	expect(scenarioFiles('later', 'ssp585')!.files).toHaveLength(0);
	expect(scenarioFiles('missing', 'ssp585')).toBeUndefined();
});

test('a late read goes to its own page, once, without replacing other versions', async () => {
	watchOpenedPacks(watchPack);
	vi.stubGlobal('location', { pathname: '/first', href: 'https://example.test/first' });
	const source = { ...manifest, files: [{ path: 'one', sha256: await sha256Hex('verified') }, manifest.files[2]] };
	vi.stubGlobal('fetch', async (url: string | URL) => new Response(String(url).endsWith('manifest.json') ? JSON.stringify(source) : 'verified'));

	const pending = VerifiedPack.open('manifest.json');
	location.pathname = '/second';
	const pack = await pending;
	const first = () => [...get(pages).get('/first')!.values()];
	expect(first()[0]!.files).toEqual([]);
	await Promise.all([pack.bytes('one'), pack.text('one')]);
	await expect(pack.text('two')).rejects.toThrow('checksum');
	expect(first()[0]!.files.map((file) => file.path)).toEqual(['one']);
	expect(get(pages).has('/second')).toBe(false);

	pageReader('/first')(packFacts(manifest, { url: pack.url, sha256: 'other' }));
	expect(first().map((facts) => facts.sha256)).toEqual([pack.sha256, 'other']);
});
