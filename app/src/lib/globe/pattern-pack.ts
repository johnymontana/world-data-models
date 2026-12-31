// Array packs: gridded fields as static Zarr files, described by a manifest in
// the same style as the graph packs (source, licence, attribution, checksums).
//
// The reader is zarrita over a store that checks every file it fetches against
// the manifest, so a field on screen is the field the manifest names.

import * as zarr from 'zarrita';
import { gridFromCoordinates, type LonLatGrid } from './grid';

export interface ArraySource {
	name: string;
	url: string;
	version?: string;
	doi?: string;
	licence: string;
	/** The licence text carried by the source file itself, verbatim. */
	licence_in_file?: string;
	licence_note?: string;
	attribution: string;
	retrieved: string;
}

export interface ArrayEntry {
	id: string;
	/** Directory of the Zarr store, relative to the manifest. */
	store: string;
	zarr_format: 2 | 3;
	/** Name of the array inside the store. */
	array: string;
	dtype: string;
	shape: number[];
	chunks: number[];
	units: string;
	statistics: { area_weighted_mean: number; min: number; max: number };
}

export interface ArrayPackManifest {
	format: number;
	kind: 'array';
	name: string;
	title: string;
	description: string;
	placeholder: boolean;
	/** True for an analytic stand-in. The UI must label it and never call it model output. */
	synthetic: boolean;
	built: string;
	licence: string;
	attribution: string;
	sources: ArraySource[];
	arrays: ArrayEntry[];
	files: { file: string; bytes: number; sha256: string }[];
	bytes: number;
	sha256: string;
}

export interface PatternField {
	/** Absolute URL of the Zarr store, for readers other than this one. */
	storeUrl: string;
	manifest: ArrayPackManifest;
	entry: ArrayEntry;
	grid: LonLatGrid;
	/** Row-major, `nlat` rows of `nlon` values, in the store's own order. */
	data: Float32Array;
	/** Stored bytes fetched and verified (before any transport compression). */
	bytesRead: number;
	filesRead: number;
	loadMs: number;
}

const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** A read-only zarrita store over the pack's files that rejects any file whose hash is not the manifest's. */
function verifiedStore(packUrl: URL, manifest: ArrayPackManifest, storeDir: string) {
	const expected = new Map(manifest.files.map((f) => [f.file, f.sha256]));
	const read = { bytes: 0, files: 0 };
	const store: zarr.AsyncReadable = {
		async get(key) {
			// Keys are absolute within the store: `/pattern/zarr.json`.
			const file = storeDir + key;
			const sha256 = expected.get(file);
			// Zarr readers probe for optional keys; anything the manifest does not list is absent.
			if (!sha256) return undefined;
			const response = await fetch(new URL(file, packUrl));
			if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
			const bytes = new Uint8Array(await response.arrayBuffer());
			if (hex(await crypto.subtle.digest('SHA-256', bytes)) !== sha256) {
				throw new Error(`${file}: does not match the checksum in the manifest`);
			}
			read.bytes += bytes.length;
			read.files += 1;
			return bytes;
		}
	};
	return { store, read };
}

/** Fetch a pack's manifest and read its first array, with its grid, into memory. */
export async function loadPattern(manifestUrl: string): Promise<PatternField> {
	const start = performance.now();
	const packUrl = new URL(manifestUrl, location.href);
	const response = await fetch(packUrl);
	if (!response.ok) throw new Error(`pattern pack manifest: HTTP ${response.status}`);
	const manifest = (await response.json()) as ArrayPackManifest;
	const entry = manifest.arrays[0];
	if (manifest.kind !== 'array' || !entry) throw new Error('not an array pack');

	const { store, read } = verifiedStore(packUrl, manifest, entry.store);
	const root = zarr.root(store);
	const open = (name: string) => {
		const at = root.resolve(name);
		return entry.zarr_format === 3 ? zarr.open.v3(at, { kind: 'array' }) : zarr.open.v2(at, { kind: 'array' });
	};
	const readAll = async (name: string) => zarr.get(await open(name));
	const [field, lon, lat] = await Promise.all([readAll(entry.array), readAll('lon'), readAll('lat')]);

	if (!(field.data instanceof Float32Array)) throw new Error(`${entry.array}: expected float32`);
	const grid = gridFromCoordinates(lon.data as Float64Array, lat.data as Float64Array);
	if (field.shape[0] !== grid.nlat || field.shape[1] !== grid.nlon) throw new Error(`${entry.array}: shape does not match lat and lon`);

	return { storeUrl: new URL(entry.store, packUrl).href, manifest, entry, grid, data: field.data, bytesRead: read.bytes, filesRead: read.files, loadMs: performance.now() - start };
}
