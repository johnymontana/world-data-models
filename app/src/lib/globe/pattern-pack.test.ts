// The shipped pack, read as the page reads it, and recomputed from its own layers.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openPatterns, type PatternManifest } from './pattern-pack';

const dir = join(import.meta.dirname, '../../../static/packs/patterns');
const URL_ = 'https://x.test/patterns/manifest.json';
let manifest: PatternManifest;

beforeEach(() => {
	manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as PatternManifest;
	vi.stubGlobal('fetch', async (url: string | URL) => {
		const file = new URL(url).pathname.replace('/patterns/', '');
		return new Response(file === 'manifest.json' ? JSON.stringify(manifest) : readFileSync(join(dir, file)));
	});
});
afterEach(() => vi.unstubAllGlobals());

test('every pattern has an area-weighted mean of 1, and mean, sd and agreement follow from the ten layers', async () => {
	const pack = await openPatterns(URL_);
	const layers = await pack.layers();
	const { nlon, nlat, lat0, dlat } = pack.grid;
	expect([nlon, nlat, layers.length]).toEqual([288, 180, 10]);
	const sine = (lat: number) => Math.sin((lat * Math.PI) / 180);
	for (const layer of layers) {
		let sum = 0;
		for (let k = 0; k < layer.length; k += 1) {
			const lat = lat0 + Math.floor(k / nlon) * dlat;
			sum += (layer[k]! * (sine(lat + dlat / 2) - sine(lat - dlat / 2))) / 2 / nlon;
		}
		// Half a stored step would be 5e-4 per cell; over the globe the rounding averages out.
		expect(Math.abs(sum - 1)).toBeLessThan(1e-4);
	}
	const worst = { mean: 0, sd: 0, agree: 0, disagree: 0 };
	for (let k = 0; k < nlon * nlat; k += 1) {
		const steps = layers.map((layer) => Math.round(layer[k]! * 1000));
		const total = steps.reduce((a, b) => a + b);
		const values = steps.map((v) => v / 1000);
		const mean = values.reduce((a, b) => a + b) / 10;
		const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / 10);
		// |v - mean| <= 25% of |mean|, in whole numbers.
		const agree = steps.filter((v) => 4 * Math.abs(10 * v - total) <= Math.abs(total)).length;
		worst.mean = Math.max(worst.mean, Math.abs(mean - pack.mean[k]!));
		worst.sd = Math.max(worst.sd, Math.abs(sd - pack.sd[k]!));
		if (agree !== pack.agree[k]) worst.agree += 1;
		if (pack.disagree[k] !== (agree < 8 ? 1 : 0)) worst.disagree += 1;
	}
	// Stored in steps of 0.001.
	expect(worst.mean).toBeLessThan(5.01e-4);
	expect(worst.sd).toBeLessThan(5.01e-4);
	expect([worst.agree, worst.disagree]).toEqual([0, 0]);
	// It takes 1.2 to 1.6 s at a load average of 17 to 33 on 4 cores, and 4 to 16 s at 27 to 55.
}, 60_000);

test('a chunk missing from the manifest is an error, not a field of zeros', async () => {
	const without = (part: string) => (manifest.files = manifest.files.filter((f) => !f.file.includes(part)));
	without('/pattern/c/3/');
	const pack = await openPatterns(URL_);
	await expect(pack.layers()).rejects.toThrow(/pattern\/c\/3\/0\/0 is missing from the manifest/);
	without('/mean/c/');
	await expect(openPatterns(URL_)).rejects.toThrow(/mean\/c\/0\/0 is missing from the manifest/);
});

test('all 58 regions have a mean in every model', async () => {
	const { regions } = await openPatterns(URL_);
	expect(regions).toHaveLength(58);
	expect(regions.every((r) => r.cells > 0 && r.means.length === 10 && r.means.every(Number.isFinite))).toBe(true);
});

test('every source has a DOI or a licence that allows redistribution, and no file says non-commercial', () => {
	const runs = manifest.sources.filter((s) => s.model);
	expect(runs).toHaveLength(20);
	for (const s of runs) {
		expect(s.doi).toMatch(/^10\.22033\/ESGF\/CMIP6\.\d+$/);
		expect(s.licence_in_file).toBeTruthy();
		expect(s.licence_in_file).not.toMatch(/non-?commercial/i);
	}
	for (const s of manifest.sources) expect(['CC-BY-4.0', 'CC0-1.0']).toContain(s.licence);
});

test('gzip files carry no time of writing, so a rebuild gives the same bytes', () => {
	const store = join(dir, manifest.store);
	const chunks = readdirSync(store, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'zarr.json');
	expect(chunks).toHaveLength(15);
	for (const { parentPath, name } of chunks) {
		const bytes = readFileSync(join(parentPath, name));
		expect([bytes[0], bytes[1], bytes.readUInt32LE(4)]).toEqual([0x1f, 0x8b, 0]);
	}
});

test('the pack and the atlas name the commit of the spatial tools, and the pack was made from the shipped atlas', () => {
	const atlas = JSON.parse(readFileSync(join(dir, '../../bundles/atlas-native.json'), 'utf8')) as {
		sha256: string;
		build: { placeholder: boolean; tools: { 'spatially-relate': { commit: string } } };
	};
	const built = (manifest as unknown as { built_with: Record<string, string> }).built_with;
	expect(built['spatially-relate']).toMatch(/^[0-9a-f]{40}$/);
	expect(atlas.build.tools['spatially-relate'].commit).toMatch(/^[0-9a-f]{40}$/);
	expect((manifest.sources.find((s) => !s.model) as unknown as { bundle_sha256: string }).bundle_sha256).toBe(atlas.sha256);
	// The page calls its outlines and names the IPCC's own; a stand-in would have to be labelled.
	expect(atlas.build.placeholder).toBe(false);
});
