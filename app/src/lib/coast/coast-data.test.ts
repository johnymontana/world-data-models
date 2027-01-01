// The data of the first coastal study area, as shipped: the pack read through the
// verified reader, and the bundle opened in the app's engine. Nothing is flooded here.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as zarr from 'zarrita';
import initRelate, { RelateDb } from '@relate/relate-wasm';
import { openSpatial } from '@johnymontana/spatially-relate';
import { sha256Hex, VerifiedPack } from '../packs/verified';

const root = join(import.meta.dirname, '../../../..');
const json = (...path: string[]) => JSON.parse(readFileSync(join(root, ...path), 'utf8'));
const place = json('pipeline/places.json').places.find((p: { id: string }) => p.id === 'charleston');

interface Manifest {
	place: { box: number[] };
	store: string;
	grid: { nlat: number; nlon: number; centres: number[] };
	elevation: {
		offset_added_m: number;
		sea_level_steps: { steps: { step_m: number; confidence: number }[] };
		known_bias: { roads: string };
	};
	sea_level: { scenarios: string[]; quantiles: Record<string, number>; baseline: number[] };
	mean_sea_level: {
		value_m: number;
		period: number[];
		station_datum_m: number;
		navd88_on_station_datum_m: number;
		navd88_zero_in_egm2008_m: number;
	};
	datum_rule: { applies_to: string };
}

let pack: VerifiedPack<Manifest>;
const csv = async (file: string) =>
	new TextDecoder()
		.decode(await pack.bytes(file))
		.trim()
		.split('\n')
		.slice(1)
		.map((line) => line.split(','));
async function grid(name: string) {
	const { store } = pack.manifest;
	const reader = {
		get: (key: string) => (pack.has(`${store}${key}`) ? pack.bytes(`${store}${key}`) : Promise.resolve(undefined))
	};
	const array = await zarr.open(zarr.root(reader).resolve(name), { kind: 'array' });
	return (await zarr.get(array)).data as Int16Array | Uint8Array | Float64Array;
}

beforeAll(async () => {
	vi.stubGlobal('fetch', async (url: string | URL) => new Response(readFileSync(join(root, 'packs', new URL(url).pathname))));
	pack = await VerifiedPack.open<Manifest>('https://x.test/coast-charleston/manifest.json');
});
afterAll(() => vi.unstubAllGlobals());

test('the grid covers the box of places.json, one arcsecond a cell', async () => {
	const [west, south, east, north] = place.box;
	expect(pack.manifest.place.box).toEqual(place.box);
	const [lon, lat] = [await grid('lon'), await grid('lat')];
	expect([lat.length, lon.length]).toEqual([pack.manifest.grid.nlat, pack.manifest.grid.nlon]);
	expect(lon.length).toBe(Math.round((east - west) * 3600));
	expect(lat.length).toBe(Math.round((north - south) * 3600));
	expect([lon[0], lat.at(-1)]).toEqual([west, south]);
	expect(lon[1]! - lon[0]!).toBeCloseTo(1 / 3600, 9);
	expect(lat[0]! - lat[1]!).toBeCloseTo(1 / 3600, 9);
});

test('known points: the harbour is sea without a height, the hospitals stand on land', async () => {
	const [lon, lat, elevation, sea] = await Promise.all(['lon', 'lat', 'elevation', 'sea'].map(grid));
	const at = (x: number, y: number) => Math.round((lat![0]! - y) * 3600) * lon!.length + Math.round((x - lon![0]!) * 3600);
	// Mid-harbour between the peninsula and Fort Sumter: class "river" in the source, sea here.
	const harbour = at(-79.905, 32.765);
	expect([sea![harbour], elevation![harbour]]).toEqual([1, -32768]);
	for (const [x, y] of [[-79.9474, 32.7847], [-80.042, 32.8087], [-79.851, 32.8211]] as const) {
		expect(sea![at(x, y)]).toBe(0);
		expect(elevation![at(x, y)]! / 100).toBeGreaterThan(0);
		expect(elevation![at(x, y)]! / 100).toBeLessThan(10);
	}
	// Ground and sea never share a cell.
	expect(sea!.some((wet, cell) => wet === 1 && elevation![cell] !== -32768)).toBe(false);
});

test('the datum is converted on the sea level, never on the ground', async () => {
	const msl = pack.manifest.mean_sea_level;
	expect(pack.manifest.datum_rule.applies_to).toBe('sea level');
	expect(pack.manifest.elevation.offset_added_m).toBe(0);
	// The same years as the projections are relative to.
	expect(msl.period).toEqual(pack.manifest.sea_level.baseline);

	const months = await csv('tide-gauge-monthly.csv');
	expect(months).toHaveLength(240);
	const mean = months.reduce((sum, row) => sum + Number(row[2]), 0) / months.length;
	expect(mean).toBeCloseTo(msl.station_datum_m, 4);

	// Worked example, SSP5-8.5 in 2100, median. Mean sea level of 1995-2014 is 1.7657 m above
	// the gauge's zero; NAVD88 is 1.800 m above it, and its own zero is at -0.253 m in EGM2008.
	const baseline = 1.7657 - 1.8 + -0.253;
	expect(msl.navd88_on_station_datum_m).toBe(1.8);
	expect(msl.navd88_zero_in_egm2008_m).toBe(-0.253);
	expect(msl.value_m).toBeCloseTo(baseline, 3);
	const rise = (await csv('sea-level.csv')).find((row) => row[0] === 'ssp585' && row[1] === '2100')!;
	expect(Number(rise[4])).toBe(986);
	expect(msl.value_m + Number(rise[4]) / 1000).toBeCloseTo(0.699, 3);
});

test('the manifest carries the limits the elevation\'s authors state, for a page to show', () => {
	// Pronk et al. 2024, Usage Notes: 1.48 m or higher at 68% confidence, 1 m at 50%.
	const { sea_level_steps, known_bias } = pack.manifest.elevation;
	expect(sea_level_steps.steps.map((s) => [s.step_m, s.confidence])).toEqual([[1.48, 0.68], [1, 0.5]]);
	expect(known_bias.roads).toMatch(/embankments.*too low/i);
});

test('sea level: every scenario and decade, quantiles in order', async () => {
	const rows = await csv('sea-level.csv');
	expect(rows).toHaveLength(pack.manifest.sea_level.scenarios.length * 14);
	for (const row of rows) {
		const values = row.slice(2).map(Number);
		expect(values).toHaveLength(Object.keys(pack.manifest.sea_level.quantiles).length);
		expect(values).toEqual([...values].sort((a, b) => a - b));
		expect(values.every(Number.isInteger)).toBe(true);
	}
	// Read from NASA's Sea Level Projection Tool, a second publication of the same numbers.
	expect(rows.find((row) => row[0] === 'ssp245' && row[1] === '2100')!.slice(2)).toEqual(['509', '605', '780', '1029', '1242']);
});

test('the bundle opens in the engine, its heights are the pack\'s, and two hospitals are joined by a route', async () => {
	const report = json('app/static/bundles/coast-charleston.json');
	const bytes = readFileSync(join(root, 'app/static/bundles/coast-charleston.rl'));
	expect(await sha256Hex(bytes)).toBe(report.sha256);
	expect(report.build.place.box).toEqual(place.box);

	const from = (name: string, file: string) => readFileSync(join(dirname(createRequire(import.meta.url).resolve(name)), file));
	await initRelate({ module_or_path: from('@relate/relate-wasm', 'relate_bg.wasm') });
	const db = RelateDb.openBundle(bytes, 'ontology');
	const rows = (statement: string) => JSON.parse(db.execute(statement, '{}') as string).rows;
	expect(rows('MATCH (n) RETURN count(n) AS n')[0].n).toBe(report.nodes);
	expect(rows('MATCH ()-[r]->() RETURN count(r) AS n')[0].n).toBe(report.relationships);
	expect(rows("MATCH ()-[s:SEGMENT]->() WHERE 'is_under_construction' IN s.roadFlags RETURN count(s) AS n")[0].n).toBe(0);
	expect(rows('MATCH (j:Junction) WHERE NOT (j)-[:SEGMENT]-() RETURN count(j) AS n')[0].n).toBe(0);
	expect(rows('MATCH ()-[s:SEGMENT]->() WHERE s.sampleCm IS NULL AND s.unsampled IS NULL RETURN count(s) AS n')[0].n).toBe(0);

	const elevation = await grid('elevation');
	const sampled = rows('MATCH ()-[s:SEGMENT]->() WHERE s.sampleCm IS NOT NULL RETURN s.sampleCells AS cells, s.sampleCm AS cm ORDER BY s.key LIMIT 500');
	expect(sampled).toHaveLength(500);
	for (const { cells, cm } of sampled) expect(cells.map((cell: number) => elevation[cell])).toEqual(cm);

	const hospitals = rows('MATCH (h:Hospital) RETURN h.name AS name, h.loc.longitude AS lon, h.loc.latitude AS lat');
	expect(hospitals.map((h: { name: string }) => h.name).sort()).toEqual(place.hospitals.map((h: { name: string }) => h.name).sort());
	const at = (name: string): [number, number] => {
		const { lon, lat } = hospitals.find((h: { name: string }) => h.name === name);
		return [lon, lat];
	};
	const spatial = await openSpatial({
		db,
		ontology: false,
		spatialWasm: from('@johnymontana/spatially-relate', 'generated/relate_geo_web_bg.wasm')
	});
	const router = await spatial.router({ profile: 'car', 'max-snap-m': 500 });
	const route = router.waypoints([at('Roper Hospital'), at('Novant Health East Cooper Medical Center')]);
	if (!route.ok) throw new Error(route.reason);
	// Across the Cooper River: 10 km in a straight line.
	expect(route.lengthM).toBeGreaterThan(10_000);
	expect(route.lengthM).toBeLessThan(20_000);
	// It takes 5 to 7 s at a load average of 16 to 19 on 4 cores, and 46 to 102 s at 24 to 31.
	// On otherwise idle Linux with 5 logical CPUs and a 4-CPU quota, 11.56 s at a one-minute load of 1.26 to 1.28.
}, 360_000);
