import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ConnectRequest } from '../models/inundation';
import { connectCoast, depthMetres, waterMm, type CoastManifest } from './grid';

// Capture exactly what is handed to the inundation worker, detaching its inputs.
const connect = vi.hoisted(() => vi.fn());
vi.mock('../models/inundation', () => ({ inundationService: () => ({ connect }) }));

const url = 'https://x.test/coast-charleston/manifest.json';
const packs = join(import.meta.dirname, '../../../../packs');
let manifest: CoastManifest & { files: { file: string; sha256: string }[] };
let sent: ConnectRequest;
beforeEach(() => {
	manifest = JSON.parse(readFileSync(join(packs, 'coast-charleston/manifest.json'), 'utf8'));
	vi.stubGlobal('fetch', async (path: string | URL) => new Response(
		String(path) === url ? JSON.stringify(manifest) : readFileSync(join(packs, new URL(path).pathname))
	));
	connect.mockImplementation((args: ConnectRequest) => {
		sent = structuredClone(args, { transfer: [args.elevation.buffer, args.sea.buffer, args.noData!.buffer] });
		return {};
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	connect.mockReset();
});

test('one connection with the actual cell edges, sea seeds and integer heights in mm', async () => {
	const coast = await connectCoast(url);
	expect(connect).toHaveBeenCalledOnce();
	expect(sent).toMatchObject({ rows: 792, cols: 1080, neighbours: 8 });
	expect(coast.grid).toEqual({ nlon: 1080, nlat: 792, lon0: -80.1, lat0: 32.91972222222222, dlon: 1 / 3600, dlat: -1 / 3600 });
	expect(sent.bounds).toEqual({ firstLatitude: 32.91972222222222 + 1 / 7200, lastLatitude: 32.7 - 1 / 7200, longitudeSpan: 0.3 });
	// Values read separately from the shipped centimetre and sea chunks.
	expect(sent.elevation[525429]).toBe(2050);
	expect(sent.elevation[338]).toBe(700);
	expect([sent.sea[338], sent.noData![338], coast.sea[338]]).toEqual([0, 0, 0]);
	expect([sent.sea[602262], sent.noData![602262], coast.sea[602262]]).toEqual([1, 1, 1]);
	expect([sent.sea[192], sent.noData![192], coast.sea[192]]).toEqual([0, 1, 2]);
	const counts = [0, 0, 0];
	for (const cell of coast.sea) counts[cell]!++;
	const { land, sea, water_not_sea } = coast.manifest.cells;
	expect(counts).toEqual([land, sea, water_not_sea]);
});

test('each assessed value is a rise relative to the gauge baseline, including 2150', async () => {
	const { manifest, projections } = await connectCoast(url);
	expect(projections).toHaveLength(5 * 14 * 5);
	const rises = projections.filter((p) => p.scenario === 'ssp585' && p.quantile === 'p50');
	expect(rises.at(-1)).toMatchObject({ year: 2150, riseMm: 1629 });
	const median = rises.find((p) => p.year === 2100)!;
	expect(median.riseMm).toBe(986);
	expect(waterMm(manifest, 0)).toBe(-287);
	expect(waterMm(manifest, median.riseMm)).toBe(699);
	expect(waterMm(manifest, median.riseMm + 1)).toBe(sent.elevation[338]);
});

test('depth is in metres on the map, preserving zero and missing values', () => {
	const depth = depthMetres(Float32Array.of(0, 1250, NaN));
	expect(depth).toEqual(Float32Array.of(0, 1.25, NaN));
});

test('a different baseline is refused before connecting', async () => {
	manifest.mean_sea_level.period = [1983, 2001];
	await expect(connectCoast(url)).rejects.toThrow(/baseline/);
	expect(connect).not.toHaveBeenCalled();
});

test('a missing terrain chunk cannot silently become fill values', async () => {
	manifest.files = manifest.files.filter(({ file }) => file !== 'grid.zarr/elevation/c/0/0');
	await expect(connectCoast(url)).rejects.toThrow(/missing from the manifest/);
	expect(connect).not.toHaveBeenCalled();
});

test('a bad projection checksum prevents connection', async () => {
	manifest.files.find(({ file }) => file === 'sea-level.csv')!.sha256 = '0'.repeat(64);
	await expect(connectCoast(url)).rejects.toThrow(/checksum/);
	expect(connect).not.toHaveBeenCalled();
});
