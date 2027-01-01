// The `patterns` pack: how much each place warms per degree of global warming,
// in several climate models, with their mean, spread and agreement. Built by
// pipeline/build_pattern_pack.py; the manifest says from what.
//
// The reader is zarrita over a store that checks every file it fetches against
// the manifest (see ../packs/verified.ts), so a field on screen is the field the manifest names.

import * as zarr from 'zarrita';
import { VerifiedPack, type PackIdentity } from '../packs/verified';
import { gridFromCoordinates, type LonLatGrid } from './grid';

export interface PatternSource {
	name: string;
	url: string;
	version: string;
	doi?: string;
	/** The model this run belongs to; absent for a source that is not model output. */
	model?: string;
	experiment?: string;
	licence: string;
	licence_url: string;
	/** The licence text carried by the source file itself, verbatim. */
	licence_in_file?: string;
	licence_note?: string;
	attribution: string;
	retrieved: string;
}

export interface PatternManifest {
	format: 2;
	kind: 'array';
	name: string;
	title: string;
	description: string;
	licence: string;
	licence_url: string;
	attribution: string;
	period: { baseline: [number, number]; future: [number, number]; scenario: string };
	models: { id: string; member: string; native_grid: string; warming_between_periods_degC: number }[];
	/** Models agree in a cell if at least `share` of them are within `within` of the mean, both fractions. */
	agreement: { within: number; share: number; rule: string; disagreeing_area_share: number };
	sources: PatternSource[];
	/** Directory of the Zarr store, relative to the manifest. */
	store: string;
	grid: { lon_step: number; lat_step: number; remapping: string };
	regions: { file: string; method: string };
	files: { file: string; bytes: number; sha256: string }[];
}

/** Area-weighted mean pattern of each model over one reference region. */
export interface RegionPattern {
	key: string;
	cells: number;
	/** In the order of `PatternPack.models`. */
	means: number[];
}

export interface PatternPack {
	identity: PackIdentity;
	manifest: PatternManifest;
	grid: LonLatGrid;
	models: string[];
	/** Row-major, `nlat` rows of `nlon` values: the mean of the models, °C per °C. */
	mean: Float32Array;
	/** Standard deviation across the models. */
	sd: Float32Array;
	/** How many models are near the mean, as the manifest's agreement rule defines it. */
	agree: Uint8Array;
	/** 1 where too few models are near the mean for the manifest's agreement rule, else 0. */
	disagree: Uint8Array;
	regions: RegionPattern[];
	/** Every model's own pattern, in the order of `models`. Fetched on the first call. */
	layers(): Promise<Float32Array[]>;
}

/** A chunk of an array, as opposed to a metadata key a reader merely probes for. */
const CHUNK = /\/c(\/\d+)+$/;

/**
 * A read-only zarrita store over the pack's files, each checked against the
 * manifest. Zarr readers probe for optional metadata, so an unlisted metadata
 * key is absent. An unlisted chunk is an error: Zarr would fill it with zeros,
 * which on this map would read as "no warming here".
 */
export function verifiedStore(pack: Pick<VerifiedPack, 'has' | 'bytes' | 'url'>, storeDir: string): zarr.AsyncReadable {
	return {
		async get(key) {
			const file = storeDir + key;
			if (pack.has(file)) return pack.bytes(file);
			if (CHUNK.test(key)) throw new Error(`${file} is missing from the manifest ${pack.url}`);
			return undefined;
		}
	};
}

export async function openPatterns(manifestUrl: string): Promise<PatternPack> {
	const pack = await VerifiedPack.open<PatternManifest>(manifestUrl);
	const { manifest } = pack;
	if (manifest.kind !== 'array' || manifest.format !== 2) throw new Error('not a pattern pack this page can read');
	const models = manifest.models.map((m) => m.id);

	const root = zarr.root(verifiedStore(pack, manifest.store));
	const open = (name: string) => zarr.open.v3(root.resolve(name), { kind: 'array' });
	const read = async (name: string) => (await zarr.get(await open(name))).data;
	const [mean, sd, agree, lon, lat, regionsText] = await Promise.all([read('mean'), read('sd'), read('agree'), read('lon'), read('lat'), pack.text(manifest.regions.file)]);

	const grid = gridFromCoordinates(lon as Float64Array, lat as Float64Array);
	const cells = grid.nlon * grid.nlat;
	const plane = (data: unknown, name: string): Float32Array => {
		if (!(data instanceof Float32Array) || data.length !== cells) throw new Error(`${name}: expected ${cells} float32 values`);
		return data;
	};
	if (!(agree instanceof Uint8Array) || agree.length !== cells) throw new Error(`agree: expected ${cells} counts`);

	const table = JSON.parse(regionsText) as { layers: string[]; regions: { key: string; cells: number; means: Record<string, number> }[] };
	if (table.layers.join() !== models.join()) throw new Error('the regional table and the manifest list different models');

	let layers: Promise<Float32Array[]> | undefined;
	const readLayers = async () => {
		const array = await open('pattern');
		return Promise.all(models.map(async (model, k) => plane((await zarr.get(array, [k, null, null])).data, model)));
	};

	return {
		identity: { name: manifest.name, sha256: pack.sha256 },
		manifest,
		grid,
		models,
		mean: plane(mean, 'mean'),
		sd: plane(sd, 'sd'),
		agree,
		disagree: agree.map((n) => (n < manifest.agreement.share * models.length ? 1 : 0)),
		regions: table.regions.map(({ key, cells: n, means }) => ({ key, cells: n, means: models.map((m) => means[m]!) })),
		layers() {
			layers ??= readLayers();
			// A failed download may be tried again.
			layers.catch(() => (layers = undefined));
			return layers;
		}
	};
}
