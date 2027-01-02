// Read the study area once. Each subsequent sea level reuses its connection levels.
import * as zarr from 'zarrita';
import type { LonLatGrid } from '../globe/grid';
import { verifiedStore } from '../globe/pattern-pack';
import { inundationService, type ConnectedWindow } from '../models/inundation';
import type { LicenceEntry } from '../packs/licence';
import { VerifiedPack, type PackIdentity } from '../packs/verified';

type Box = [number, number, number, number];

export interface CoastManifest {
	format: number;
	kind: string;
	name: string;
	title: string;
	place: { id: string; name: string; box: Box };
	store: string;
	grid: { nlat: number; nlon: number; centres: Box; crs: string; cell: string };
	cells: { land: number; sea: number; water_not_sea: number };
	elevation: {
		vertical_datum: string;
		offset_added_m: number;
		kind: string;
		time_coverage: string;
		error: { mean_absolute_m: number; root_mean_square_m: number; bias_m: number; against: string; source: string };
		sea_level_steps: {
			steps: { step_m: number; confidence: number; or_higher?: boolean }[];
			for_root_mean_square_m: number;
			statement: string;
			source: string;
		};
		known_bias: { roads: string; trees: string; source: string };
		range_m: [number, number];
	};
	sea: { rule: string };
	sea_level: {
		file: string;
		quantity: string;
		confidence: string;
		baseline: [number, number];
		quantiles: Record<string, number>;
		scenarios: string[];
		location: { id: number; kind: string; lon: number; lat: number; distance_km: number };
		method: string;
	};
	mean_sea_level: {
		value_m: number;
		datum: string;
		period: [number, number];
		gauge: { name: string; noaa: string; psmsl: number; lon: number; lat: number };
		navd88_to_egm2008_uncertainty_m: number;
		uncertainty_note: string;
		url: string;
	};
	datum_rule: { applies_to: string; statement: string; epochs: string };
	sources: (LicenceEntry & {
		name: string;
		url: string;
		version: string;
		doi?: string;
		licence_url: string;
		licence_note?: string;
		attribution: string;
		acknowledgement?: string;
		changes?: string;
		retrieved: string;
	})[];
}

export interface Projection {
	scenario: string;
	year: number;
	quantile: string;
	riseMm: number;
}

export interface CoastGrid {
	manifest: CoastManifest;
	identity: PackIdentity;
	files: string[];
	grid: LonLatGrid;
	/** 0 ground, 1 sea, 2 other water or missing height. */
	sea: Uint8Array;
	/** Heights and depths in millimetres. Release when leaving the page. */
	window: ConnectedWindow;
	projections: Projection[];
}

/** The gauge correction belongs on the water alone. Keep equality exact even in float32. */
export function waterMm(manifest: CoastManifest, riseMm: number): number {
	return Math.round(manifest.mean_sea_level.value_m * 1000) + riseMm;
}

/** Change the worker's single-use depth frame in place. Dry and unknown cells stay NaN. */
export function depthMetres(depth: Float32Array): Float32Array {
	for (let i = 0; i < depth.length; i++) depth[i] = depth[i]! / 1000;
	return depth;
}

function readProjections(csv: string, table: CoastManifest['sea_level']): Projection[] {
	const [header, ...rows] = csv.trim().split(/\r?\n/);
	const columns = header!.split(',');
	const quantiles = Object.keys(table.quantiles);
	const indices = quantiles.map((key) => columns.indexOf(`${key}_mm`));
	if (columns[0] !== 'scenario' || columns[1] !== 'year' || indices.includes(-1) || !rows.length) {
		throw new Error('Expected sea-level quantiles in millimetres');
	}
	return rows.flatMap((row) => {
		const fields = row.split(',');
		const scenario = fields[0]!;
		const year = Number(fields[1]);
		if (!table.scenarios.includes(scenario) || !Number.isInteger(year) || year <= 0) throw new Error('Unknown sea-level scenario or year');
		return quantiles.map((quantile, i) => {
			const value = fields[indices[i]!];
			if (!value || !/^-?\d+$/.test(value)) throw new Error(`Invalid ${quantile} rise for ${scenario} in ${year}`);
			return { scenario, year, quantile, riseMm: Number(value) };
		});
	});
}

/** The shared service rejects all pending calls when disposed. Silence
 * after external termination would otherwise outlive a visit to the page. */
export async function waitForTerrain<T>(answer: Promise<T>) {
	const deadline = setTimeout(() => inundationService().dispose('The inundation worker stopped responding.'), 60_000);
	try {
		return await answer;
	} finally {
		clearTimeout(deadline);
	}
}

export async function connectCoast(url: string): Promise<CoastGrid> {
	const pack = await VerifiedPack.open<CoastManifest>(url);
	const { manifest } = pack;
	if (manifest.kind !== 'array' || manifest.format !== 1) throw new Error('Expected a coastal array pack');
	const { grid: layout, sea_level: table, mean_sea_level: mean } = manifest;
	if (mean.datum !== 'EGM2008' || manifest.elevation.vertical_datum !== 'EGM2008 geoid (EPSG:3855)'
		|| manifest.elevation.offset_added_m !== 0 || manifest.datum_rule.applies_to !== 'sea level'
		|| mean.period[0] !== table.baseline[0] || mean.period[1] !== table.baseline[1] || waterMm(manifest, 0) / 1000 !== mean.value_m) {
		throw new Error('Expected mean sea level in the ground datum for the projection baseline');
	}
	const { nlat, nlon, centres: [west, south, east, north] } = layout;
	if (layout.crs !== 'EPSG:4326' || Math.round((east - west) * 3600) !== nlon - 1 || Math.round((north - south) * 3600) !== nlat - 1) {
		throw new Error('Expected a one-arcsecond longitude and latitude grid');
	}
	const grid = { nlon, nlat, lon0: west, lat0: north, dlon: 1 / 3600, dlat: -1 / 3600 };
	const files = new Set([table.file]);
	const root = zarr.root(verifiedStore({
		url: pack.url,
		has: (file) => pack.has(file),
		bytes: (file) => {
			files.add(file);
			return pack.bytes(file);
		}
	}, manifest.store));
	const open = async (name: string) => {
		const array = await zarr.open.v3(root.resolve(name), { kind: 'array' });
		if (array.shape.length !== 2 || array.shape[0] !== nlat || array.shape[1] !== nlon) throw new Error(`Wrong grid shape for ${name}`);
		return array;
	};
	const [ground, mask, csv] = await Promise.all([open('elevation'), open('sea'), pack.text(table.file)]);
	const projections = readProjections(csv, table);
	const { attrs } = ground;
	if (attrs.units !== 'm' || attrs.scale_factor !== 0.01 || attrs.add_offset !== 0 || attrs.no_ground !== -32768
		|| attrs.vertical_datum !== 'EGM2008 (EPSG:3855)') throw new Error('Expected ground in centimetres above EGM2008');
	const [{ data: cm }, { data: sea }] = await Promise.all([zarr.get(ground), zarr.get(mask)]);
	if (!(cm instanceof Int16Array) || !(sea instanceof Uint8Array)) throw new Error('Expected int16 elevation and uint8 sea');

	// The service takes ownership of its buffers. Keep a separate display mask.
	const display = sea.slice();
	const elevation = new Float32Array(cm.length);
	const noData = new Uint8Array(cm.length);
	for (let i = 0; i < cm.length; i++) {
		if (sea[i]! > 1 || (sea[i] && cm[i] !== attrs.no_ground)) throw new Error('Sea mask disagrees with ground heights');
		if (cm[i] === attrs.no_ground) {
			noData[i] = 1;
			if (!sea[i]) display[i] = 2;
		} else {
			elevation[i] = cm[i]! * 10;
		}
	}
	// Area uses the outer edges of cells, not the place's selection box.
	const bounds = { firstLatitude: north + 1 / 7200, lastLatitude: south - 1 / 7200, longitudeSpan: nlon / 3600 };
	const window = await waitForTerrain(inundationService().connect({ rows: nlat, cols: nlon, elevation, sea, noData, neighbours: 8, bounds }));
	return { manifest, files: [...files].sort(), identity: { name: manifest.name, sha256: pack.sha256 }, grid, sea: display, window, projections };
}
