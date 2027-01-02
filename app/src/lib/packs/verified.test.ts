import { globSync, readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { fetchVerified, listFiles, sha256Hex, VerifiedPack } from './verified';

const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'; // FIPS 180-2, "abc"

function serve(files: Record<string, string | string[]>) {
	const caches: (string | undefined)[] = [];
	vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
		const body = files[String(url)];
		caches.push(init?.cache);
		if (body === undefined) return new Response('', { status: 404 });
		return new Response(Array.isArray(body) ? body.shift() : body);
	});
	return caches;
}

afterEach(() => vi.unstubAllGlobals());

test('hashes text and bytes alike', async () => {
	expect(await sha256Hex('abc')).toBe(ABC);
	expect(await sha256Hex(new Uint8Array([97, 98, 99]))).toBe(ABC);
});

test('returns listed files that match, and counts them', async () => {
	serve({ 'https://x.test/p/manifest.json': JSON.stringify({ files: [{ path: 'a.csv', sha256: ABC }] }), 'https://x.test/p/a.csv': 'abc' });
	const pack = await VerifiedPack.open('https://x.test/p/manifest.json');
	expect(await pack.text('a.csv')).toBe('abc');
	expect(pack.read).toEqual({ files: 1, bytes: 3 });
	await expect(pack.text('b.csv')).rejects.toThrow('not listed');
});

test('only verified files appear in usedFiles, once each, while every successful read counts', async () => {
	const files = ['a', 'b', 'missing', 'stale'].map((path) => ({ path, sha256: ABC }));
	serve({
		'https://x.test/manifest.json': JSON.stringify({ files }),
		'https://x.test/a': 'abc',
		'https://x.test/b': 'abc',
		'https://x.test/stale': 'abd'
	});
	const pack = await VerifiedPack.open('https://x.test/manifest.json');
	await expect(pack.text('unlisted')).rejects.toThrow('not listed');
	await expect(pack.bytes('missing')).rejects.toThrow('HTTP 404');
	await expect(pack.text('stale')).rejects.toThrow('does not match the checksum');
	expect(pack.usedFiles).toEqual([]);
	await pack.bytes('b');
	const first = pack.usedFiles;
	await Promise.all([pack.text('a'), pack.bytes('a'), pack.text('b')]);
	expect(first).toEqual(['b']);
	expect(pack.usedFiles).toEqual(['b', 'a']);
	expect(pack.read).toEqual({ files: 4, bytes: 12 });
});

test.each(['https://elsewhere.test/x', '//elsewhere.test/x', '../other/x', '%2e%2e/x', '/x'])(
	'refuses %s when opening the manifest, before requesting any file',
	async (path) => {
		const url = 'https://x.test/p/manifest.json';
		const requests: string[] = [];
		vi.stubGlobal('fetch', async (input: string | URL) => {
			requests.push(String(input));
			return Response.json({ files: [{ path: 'inside', sha256: ABC }, { path, sha256: ABC }] });
		});
		await expect(VerifiedPack.open(url)).rejects.toThrow('outside the pack');
		expect(requests).toEqual([url]);
	}
);

test('opens every committed pack manifest', async () => {
	const paths = globSync(['../packs/**/manifest.json', 'static/packs/**/manifest.json', 'static/basemap/manifest.json']);
	expect(paths.length).toBeGreaterThan(0);
	for (const path of paths) {
		const url = new URL(path, 'https://x.test/app/').href;
		serve({ [url]: readFileSync(path, 'utf8') });
		await expect(VerifiedPack.open(url)).resolves.toHaveProperty('url', url);
	}
});

test('refuses a file whose bytes are not the manifest\'s', async () => {
	serve({ 'https://x.test/a': 'abd' });
	await expect(fetchVerified('https://x.test/a', ABC)).rejects.toThrow('does not match the checksum');
});

test('replaces a stale cached copy, once', async () => {
	const caches = serve({ 'https://x.test/a': ['old', 'abc'] });
	expect(new TextDecoder().decode(await fetchVerified('https://x.test/a', ABC))).toBe('abc');
	expect(caches).toEqual(['default', 'reload']);
});

test('a missing file is an HTTP error, not a checksum error', async () => {
	serve({});
	await expect(fetchVerified('https://x.test/a', ABC)).rejects.toThrow('HTTP 404');
});

test('reads the three manifest shapes and rejects others', () => {
	expect(listFiles({ files: [{ path: 'a', sha256: 'x' }] })[0]?.path).toBe('a');
	expect(listFiles({ files: [{ file: 'b', sha256: 'x' }] })[0]?.path).toBe('b');
	expect(listFiles({ parts: [{ file: 'c', sha256: 'x' }] })[0]?.path).toBe('c');
	expect(() => listFiles({})).toThrow('lists no files');
	expect(() => listFiles({ files: [{ path: 'a' }] })).toThrow('no sha256');
});
