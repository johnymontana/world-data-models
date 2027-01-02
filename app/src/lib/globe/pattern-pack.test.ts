// The shipped pack, read as the page reads it, and recomputed from its own layers.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openPatterns, type PatternManifest, type PatternPack } from './pattern-pack';
import type { Season, Variable } from './quantity';
import { scale } from './warming';

const dir = join(import.meta.dirname, '../../../static/packs/patterns');
const URL_ = 'https://x.test/patterns/manifest.json';
const FIELDS = (['tas', 'pr'] as Variable[]).flatMap((variable) => (['annual', 'djf', 'mam', 'jja', 'son'] as Season[]).map((season) => ({ variable, season })));
/** SHA-256 of every annual temperature file as first released, in pull request 15. */
const ANNUAL: Record<string, string> = {
	'regions.json': '2ee0ae48c3b4512049119ceee255f098e9bd67feb11d497703950008438b0d83',
	'tas-patterns.zarr/agree/c/0/0': '7b31ab9beea03c8e48258fecbb28fa8d22510f8c49b1fdc9e91be2e6876f8309',
	'tas-patterns.zarr/agree/zarr.json': 'be732a943272f7ab2a7452defe247dd000b419fb363c757ae261486af6894b4a',
	'tas-patterns.zarr/lat/c/0': '120355df30a221ad722809529738facd0dd915e20e0ee8d4b9a0f2f85b6b1925',
	'tas-patterns.zarr/lat/zarr.json': '74e1cffd1b3cb4167d160e78b2ac8a1cf8dbd5d79b8c917ce810d79f04c2cb7a',
	'tas-patterns.zarr/lon/c/0': '13146496a3ecb74a31e6af0e75163361d5e6958c623ffeaa3a01933c035ac7c1',
	'tas-patterns.zarr/lon/zarr.json': '1042d5d92beddaf299f6fe01db18740f73c529ab77cd48d187575cf3d8898ed2',
	'tas-patterns.zarr/mean/c/0/0': '991435f5627ead6c605d100c55d471fa4cb608f8d595d9a9ea4eb0e3b2f1595a',
	'tas-patterns.zarr/mean/zarr.json': 'dbd22c31485d05f351bbcdf06b2367923833c7a1ecff827b43ae63d8a56b8c1f',
	'tas-patterns.zarr/pattern/c/0/0/0': '81efd2a5510f207a5d6e4a7e8bdfd2fe51689517cd139afec512f78c68f99c8d',
	'tas-patterns.zarr/pattern/c/1/0/0': '6b048aeecd1caca9e696f235dfa464591089cebc6151c66d1dd69642dbc3238b',
	'tas-patterns.zarr/pattern/c/2/0/0': 'bcd199026ac3395bd711f0b0a40f33cd04d7f44f3daa08571232ec3e87aabc1d',
	'tas-patterns.zarr/pattern/c/3/0/0': '838d4936a86180d8aaf5f2f1ab23ef08cd19a768d6a01b41f5c3a7a060df158d',
	'tas-patterns.zarr/pattern/c/4/0/0': '590b761971e54d0bb48f75e1f2bfd310c691ecfe3f330fe7514c8df26354b23b',
	'tas-patterns.zarr/pattern/c/5/0/0': '32605a586b3b2e4331bfd9da74d273011bb9fc829dc3744eec087239f70b7435',
	'tas-patterns.zarr/pattern/c/6/0/0': '78e9d404f613d7737e9fee3f90d0c82c1ca985b7a916af2c84f009ae1faf2033',
	'tas-patterns.zarr/pattern/c/7/0/0': '21777c9bb67bddb22ac1d5e9340823ff22528097409151a6702aded5fbf692dd',
	'tas-patterns.zarr/pattern/c/8/0/0': '040559ae2d08e2aea8569c8591c902ffca3d07d4ecd31ed833052306a97ab0d7',
	'tas-patterns.zarr/pattern/c/9/0/0': 'c1c1f77853bf25d900d6537b5971b5794f96b1769d15fdc72856bb0e1999d75a',
	'tas-patterns.zarr/pattern/zarr.json': '005f6503304ac17067c1da1a8184a285e64854c86b8976180a76b368aa51ba71',
	'tas-patterns.zarr/sd/c/0/0': 'f8af8aa6490dde94e704a0f351959bf8e50f913392d6040f2809c742c94d5bed',
	'tas-patterns.zarr/sd/zarr.json': '087a4a2a0ee48f8d2a3755a3c5fadf486d2e0fbf939cace69254e699ebe762b4',
	'tas-patterns.zarr/zarr.json': '50cdc8161bfbd61c7826b2bc8bf98f597b81a708bcae51ca4e7af8dd1e8ac009'
};

let manifest: PatternManifest;
let fetched: string[];

beforeEach(() => {
	manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as PatternManifest;
	fetched = [];
	vi.stubGlobal('fetch', async (url: string | URL) => {
		const file = new URL(url).pathname.replace('/patterns/', '');
		fetched.push(file);
		return new Response(file === 'manifest.json' ? JSON.stringify(manifest) : readFileSync(join(dir, file)));
	});
});
afterEach(() => vi.unstubAllGlobals());

const sine = (lat: number) => Math.sin((lat * Math.PI) / 180);
const globalMean = ({ grid: { nlon, lat0, dlat } }: PatternPack, layer: Float32Array): number =>
	layer.reduce((sum, value, k) => {
		const lat = lat0 + Math.floor(k / nlon) * dlat;
		return sum + (value * (sine(lat + dlat / 2) - sine(lat - dlat / 2))) / 2 / nlon;
	}, 0);

test('the pack has both variables for the year and four seasons, on one grid', async () => {
	const { manifest: m, grid } = await openPatterns(URL_);
	expect(m.fields.map(({ variable, season }) => ({ variable, season }))).toEqual(FIELDS);
	expect([grid.nlon, grid.nlat]).toEqual([288, 180]);
});

test('the area-weighted mean of a temperature pattern is that season’s global warming over the year’s', async () => {
	const pack = await openPatterns(URL_);
	for (const season of ['annual', 'djf', 'mam', 'jja', 'son'] as Season[]) {
		const layers = await (await pack.field('tas', season)).layers();
		expect(layers).toHaveLength(10);
		layers.forEach((layer, k) => {
			const { warming_between_periods_degC: annual, seasonal_warming_between_periods_degC: seasonal } = pack.manifest.models[k]!;
			const want = season === 'annual' ? 1 : seasonal[season] / annual;
			// Half a stored step would be 5e-4 per cell; over the globe the rounding averages out.
			expect(Math.abs(globalMean(pack, layer) - want)).toBeLessThan(1e-4);
		});
	}
	// All fifty layers take 0.3 s at a load average of 8 on 4 cores, and 2.8 to 3.2 s at 25 to 30.
	// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 321 to 423 ms at a one-minute load of 1.27 to 1.35.
}, 30_000);

test.each(FIELDS)('mean, sd and agreement follow from the ten layers: $variable $season', async ({ variable, season }) => {
	const field = await (await openPatterns(URL_)).field(variable, season);
	const layers = await field.layers();
	const step = variable === 'tas' ? 0.001 : 0.01;
	const worst = { mean: 0, sd: 0, agree: 0, disagree: 0, gaps: 0 };
	for (let k = 0; k < field.mean.length; k += 1) {
		const values = layers.map((layer) => (variable === 'tas' ? Math.round(layer[k]! * 1000) / 1000 : layer[k]!));
		if (Number.isNaN(field.mean[k]!)) {
			if (variable !== 'pr' || !values.every(Number.isNaN) || !Number.isNaN(field.sd[k]!) || field.agree[k] !== 0 || field.disagree[k] !== 0) worst.gaps += 1;
			continue;
		}
		const mean = values.reduce((a, b) => a + b) / 10;
		const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / 10);
		let agree: number;
		if (variable === 'tas') {
			// |v - mean| <= 25% of |mean|, in whole numbers.
			const steps = values.map((v) => Math.round(v * 1000));
			const total = steps.reduce((a, b) => a + b);
			agree = steps.filter((v) => 4 * Math.abs(10 * v - total) <= Math.abs(total)).length;
		} else {
			agree = Math.max(values.filter((v) => v > 0).length, values.filter((v) => v < 0).length);
		}
		worst.mean = Math.max(worst.mean, Math.abs(mean - field.mean[k]!));
		worst.sd = Math.max(worst.sd, Math.abs(sd - field.sd[k]!));
		if (agree !== field.agree[k]) worst.agree += 1;
		if (field.disagree[k] !== (agree < 8 ? 1 : 0)) worst.disagree += 1;
	}
	expect(worst.mean).toBeLessThan(0.501 * step);
	expect(worst.sd).toBeLessThan(0.501 * step);
	expect([worst.agree, worst.disagree, worst.gaps]).toEqual([0, 0, 0]);
	// Each field takes under 0.25 s at a load average of 8 on 4 cores, and 0.6 to 1.4 s at 25 to 30.
	// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 99 to 430 ms per field at a one-minute load of 1.27 to 1.35.
}, 60_000);

test.each(FIELDS)('the legend counts dry area over the globe and hatching only over valid area: $variable $season', async ({ variable, season }) => {
	const pack = await openPatterns(URL_);
	const { mean, agree, entry } = await pack.field(variable, season);
	// The area-weighted mean of a zero-one mask is its share of the globe.
	const dry = globalMean(pack, mean.map((value) => Number(Number.isNaN(value))));
	const hatched = globalMean(pack, mean.map((value, k) => Number(Number.isFinite(value) && agree[k]! < 8)));
	expect(entry.agreement.disagreeing_area_share).toBe(Number((hatched / (1 - dry)).toFixed(4)));
	if (variable === 'pr') expect(entry.dry_area_share).toBe(Number(dry.toFixed(4)));
});

test('opening the pack fetches the annual temperature alone; another field comes when asked for, once', async () => {
	const pack = await openPatterns(URL_);
	await pack.first.layers();
	expect(fetched.filter((f) => f !== 'manifest.json' && f !== 'regions.json' && !f.startsWith('tas-patterns.zarr/'))).toEqual([]);
	const before = fetched.length;
	const field = await pack.field('pr', 'jja');
	const added = fetched.slice(before);
	expect(added.length).toBeGreaterThan(0);
	expect(added.every((f) => f === 'regions-pr-jja.json' || f.startsWith('pr-jja-patterns.zarr/'))).toBe(true);
	expect(await pack.field('pr', 'jja')).toBe(field);
	expect(fetched).toHaveLength(before + added.length);
});

test('a chunk missing from the manifest is an error, not a field of zeros', async () => {
	const without = (part: string) => (manifest.files = manifest.files.filter((f) => !f.file.includes(part)));
	without('tas-patterns.zarr/pattern/c/3/');
	without('pr-djf-patterns.zarr/baseline/c/4/');
	const pack = await openPatterns(URL_);
	await expect(pack.first.layers()).rejects.toThrow(/pattern\/c\/3\/0\/0 is missing from the manifest/);
	await expect((await pack.field('pr', 'djf')).layers()).rejects.toThrow(/baseline\/c\/4\/0\/0 is missing from the manifest/);
	without('tas-patterns.zarr/mean/c/');
	await expect(openPatterns(URL_)).rejects.toThrow(/mean\/c\/0\/0 is missing from the manifest/);
});

test('all 58 regions have a mean in every model, unless the region is too dry in one of them', async () => {
	const pack = await openPatterns(URL_);
	for (const { variable, season } of FIELDS) {
		const { regions, entry } = await pack.field(variable, season);
		const table = JSON.parse(readFileSync(join(dir, entry.regions), 'utf8')) as { regions: { baseline_mm_per_day?: Record<string, number> }[] };
		expect(regions).toHaveLength(58);
		regions.forEach((r, k) => {
			const dry = Object.values(table.regions[k]!.baseline_mm_per_day ?? {}).some((v) => v < pack.manifest.dry.threshold_mm_per_day);
			expect(r.cells > 0 && r.means.length === 10 && r.means.every(dry ? Number.isNaN : Number.isFinite)).toBe(true);
		});
	}
});

test('the scaling error is that of the regional patterns times each model’s warming, against the simulated changes in the pack', async () => {
	const pack = await openPatterns(URL_);
	const check = JSON.parse(readFileSync(join(dir, manifest.scaling_check.file), 'utf8')) as {
		regions: string[];
		fields: { variable: Variable; season: Season; simulated: Record<string, (number | null)[]> }[];
	};
	const rms = (values: number[]) => Math.sqrt(values.reduce((a, v) => a + v * v, 0) / values.length);
	const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
	expect(check.fields).toHaveLength(FIELDS.length);
	for (const { variable, season, simulated } of check.fields) {
		const { regions, entry } = await pack.field(variable, season);
		expect(regions.map((r) => r.key)).toEqual(check.regions);
		// [region][model], without the regions too dry for a percentage.
		const pairs = regions.flatMap((r, k) =>
			r.means.some(Number.isNaN) ? [] : [pack.models.map((m, n) => ({ estimated: scale(r.means[n]!, pack.manifest.models[n]!.at_2_degrees.global_warming_degC), simulated: simulated[m]![k]! }))]
		);
		const error = entry.scaling_error;
		expect(error.regions).toBe(pairs.length);
		if (variable === 'tas') expect(pairs).toHaveLength(58);
		// tolerance pattern-scaling/scaling-error: 5e-4
		expect(rms(pairs.flat().map((p) => p.estimated - p.simulated))).toBeCloseTo(error.one_model.error, 3);
		// tolerance pattern-scaling/scaling-error: 5e-4
		expect(rms(pairs.flat().map((p) => p.simulated))).toBeCloseTo(error.one_model.change, 3);
		// tolerance pattern-scaling/scaling-error: 5e-4
		expect(rms(pairs.map((row) => average(row.map((p) => p.estimated - p.simulated))))).toBeCloseTo(error.mean_of_models.error, 3);
		// tolerance pattern-scaling/scaling-error: 5e-4
		expect(rms(pairs.map((row) => average(row.map((p) => p.simulated))))).toBeCloseTo(error.mean_of_models.change, 3);
	}
});

test('crossing years agree with the IPCC Atlas table within the stated tolerance, and every model is accounted for', () => {
	const { crossing_years: c } = manifest.scaling_check as unknown as {
		crossing_years: { tolerance_years: number; models: { model: string; ours: Record<string, number | null>; atlas?: Record<string, number | null>; not_compared?: string }[] };
	};
	expect(c.tolerance_years).toBe(1);
	expect(c.models.map((m) => m.model)).toEqual(manifest.models.map((m) => m.id));
	expect(c.models.filter((m) => m.not_compared).map((m) => m.model)).toEqual(['EC-Earth3-Veg-LR', 'GISS-E2-1-G']);
	for (const { ours, atlas } of c.models) {
		for (const [level, year] of Object.entries(atlas ?? {})) {
			if (year === null) expect(ours[level]).toBeNull();
			// tolerance pattern-scaling/crossing-years: 1
			else expect(Math.abs(ours[level]! - year)).toBeLessThanOrEqual(1);
		}
	}
	manifest.models.forEach((m, k) => expect(m.at_2_degrees.window).toEqual([c.models[k]!.ours['2']! - 9, c.models[k]!.ours['2']! + 10]));
});

test('every source has a version, a checksum and a licence that allows redistribution, and no file says non-commercial', () => {
	const runs = manifest.sources.filter((s) => s.model);
	expect(runs).toHaveLength(40);
	expect(new Set(runs.map((s) => [s.model, s.experiment, s.variable].join())).size).toBe(40);
	for (const s of runs) {
		expect(s.doi).toMatch(/^10\.22033\/ESGF\/CMIP6\.\d+$/);
		expect(s.member).toBe(manifest.models.find((m) => m.id === s.model)!.member);
		expect(s.licence_in_file).toBeTruthy();
		expect(s.licence_in_file).not.toMatch(/non-?commercial/i);
	}
	for (const s of manifest.sources) {
		expect(['CC-BY-4.0', 'CC0-1.0']).toContain(s.licence);
		expect(s.version).toBeTruthy();
		expect(s.sha256 ?? (s as unknown as { bundle_sha256: string }).bundle_sha256).toMatch(/^[0-9a-f]{64}$/);
	}
});

test('the files of the annual temperature are those of the pack before it had seasons', () => {
	const sha = (name: string) => manifest.files.find((f) => f.file === name)?.sha256;
	expect(Object.fromEntries(Object.keys(ANNUAL).map((name) => [name, sha(name)]))).toEqual(ANNUAL);
	expect(manifest.files.filter((f) => f.file.startsWith('tas-patterns.zarr/') || f.file === 'regions.json')).toHaveLength(Object.keys(ANNUAL).length);
});

test('the pack is under the plan’s 60 MB, and gzip files carry no time of writing, so a rebuild gives the same bytes', () => {
	expect(manifest.files.reduce((sum, f) => sum + f.bytes, 0)).toBeLessThan(60e6);
	const chunks = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !/\.(json|md)$/.test(e.name));
	// Ten layers, or twenty of change and baseline, and mean, sd, agree, lat and lon.
	expect(chunks).toHaveLength(5 * 15 + 5 * 25);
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
