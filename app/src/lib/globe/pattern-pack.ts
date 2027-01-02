// The `patterns` pack: how much temperature and precipitation change at each place
// per degree of global warming, for the year and each season, in several climate
// models, with their mean, spread and agreement. Built by
// pipeline/build_pattern_pack.py; the manifest says from what.
//
// The reader is zarrita over a store that checks every file it fetches against
// the manifest (see ../packs/verified.ts), so a field on screen is the field the manifest names.
//
// Opening the pack reads the manifest and the annual temperature; every other
// field is fetched when it is asked for, and then kept.

import * as zarr from 'zarrita';
import type { LicenceEntry } from '../packs/licence';
import { VerifiedPack, type PackIdentity } from '../packs/verified';
import { gridFromCoordinates, type LonLatGrid } from './grid';
import type { Season, Variable } from './quantity';

export interface PatternSource extends LicenceEntry {
	name: string;
	url: string;
	version: string;
	doi?: string;
	/** The model this run belongs to; absent for a source that is not model output. */
	model?: string;
	member?: string;
	experiment?: string;
	variable?: Variable;
	sha256?: string;
	/** A source drawn from the atlas bundle, such as the region outlines. */
	bundle_sha256?: string;
	licence_url: string;
	/** The licence text carried by the source file itself, verbatim. */
	licence_in_file?: string;
	licence_note?: string;
	attribution: string;
	retrieved: string;
}

/** Root mean squares over the reference regions. */
export interface ErrorSize {
	/** Pattern × warming minus what the models simulate. */
	error: number;
	/** What they simulate, to compare the error with. */
	change: number;
}

export interface FieldEntry {
	variable: Variable;
	season: Season;
	/** Directory of the Zarr store, and the table of regional means; both relative to the manifest. */
	store: string;
	regions: string;
	units: string;
	/**
	 * Models agree in a cell if at least `share` of them (a fraction) are within `within` of the mean (another), or,
	 * with `sign`, change in the same direction. `disagreeing_area_share` is of the area that has a value.
	 */
	agreement: { within?: number; sign?: true; share: number; rule: string; disagreeing_area_share: number };
	/** Share of the globe too dry for a percentage. Precipitation only. */
	dry_area_share?: number;
	/** At 2 °C of global warming, in °C or %. */
	scaling_error: {
		units: string;
		regions: number;
		/** Every model and region by itself. */
		one_model: ErrorSize;
		/** After averaging the models, as the map does first. */
		mean_of_models: ErrorSize;
		largest: { region: string; error: number };
	};
}

export interface PatternManifest extends LicenceEntry {
	format: 3;
	kind: 'array';
	name: string;
	title: string;
	description: string;
	licence_url: string;
	attribution: string;
	period: { baseline: [number, number]; future: [number, number]; scenario: string };
	models: {
		id: string;
		member: string;
		native_grid: string;
		warming_between_periods_degC: number;
		seasonal_warming_between_periods_degC: Record<Exclude<Season, 'annual'>, number>;
		at_2_degrees: { window: [number, number]; global_warming_degC: number };
	}[];
	dry: { threshold_mm_per_day: number; rule: string; source: { text: string; url: string } };
	fields: FieldEntry[];
	scaling_check: { file: string; level_degC: number; method: string };
	sources: PatternSource[];
	grid: { lon_step: number; lat_step: number; remapping: string };
	regions: { method: string };
	files: { file: string; bytes: number; sha256: string }[];
}

/** Mean pattern of each model over one reference region. */
export interface RegionPattern {
	key: string;
	cells: number;
	/** In the order of `PatternPack.models`. All NaN where the region is too dry for a percentage. */
	means: number[];
}

/** One variable in one season. Values are °C per °C, or % of the baseline per °C. */
export interface PatternField {
	entry: FieldEntry;
	/** Row-major, `nlat` rows of `nlon` values: the mean of the models. NaN where it is too dry for a percentage. */
	mean: Float32Array;
	/** Standard deviation across the models. */
	sd: Float32Array;
	/** How many models agree, as the entry's agreement rule defines it; 0 where there is no value. */
	agree: Uint8Array;
	/** 1 where too few models agree for that rule, else 0. */
	disagree: Uint8Array;
	regions: RegionPattern[];
	/** Every model's own pattern, in the order of `models`. Fetched on the first call. */
	layers(): Promise<Float32Array[]>;
}

export interface PatternPack {
	identity: PackIdentity;
	manifest: PatternManifest;
	grid: LonLatGrid;
	models: string[];
	/** The annual temperature, which opening the pack reads. */
	first: PatternField;
	/** One variable in one season. Fetched on the first call for it. */
	field(variable: Variable, season: Season): Promise<PatternField>;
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

/** Keep what succeeded; a failed download may be tried again. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
	let kept: Promise<T> | undefined;
	return () => {
		if (kept) return kept;
		const started = read();
		kept = started;
		started.catch(() => (kept = undefined));
		return started;
	};
}

export async function openPatterns(manifestUrl: string): Promise<PatternPack> {
	const pack = await VerifiedPack.open<PatternManifest>(manifestUrl);
	const { manifest } = pack;
	if (manifest.kind !== 'array' || manifest.format !== 3) throw new Error('not a pattern pack this page can read');
	const models = manifest.models.map((m) => m.id);

	const array = (store: string, name: string) => zarr.open.v3(zarr.root(verifiedStore(pack, store)).resolve(name), { kind: 'array' });
	const read = async (store: string, name: string) => (await zarr.get(await array(store, name))).data;

	async function open(entry: FieldEntry, cells: number): Promise<PatternField> {
		const { store, variable, agreement } = entry;
		const plane = (data: unknown, name: string): Float32Array => {
			if (!(data instanceof Float32Array) || data.length !== cells) throw new Error(`${store}/${name}: expected ${cells} float32 values`);
			return data;
		};
		const [mean, sd, agree, regionsText] = await Promise.all([
			read(store, 'mean').then((data) => plane(data, 'mean')),
			read(store, 'sd').then((data) => plane(data, 'sd')),
			read(store, 'agree'),
			pack.text(entry.regions)
		]);
		if (!(agree instanceof Uint8Array) || agree.length !== cells) throw new Error(`${store}/agree: expected ${cells} counts`);
		const table = JSON.parse(regionsText) as { layers: string[]; regions: { key: string; cells: number; means: Record<string, number | null> }[] };
		if (table.layers.join() !== models.join()) throw new Error('the regional table and the manifest list different models');

		const perModel = async (name: string) => {
			const opened = await array(store, name);
			return Promise.all(models.map(async (model, k) => plane((await zarr.get(opened, [k, null, null])).data, `${name} of ${model}`)));
		};
		return {
			entry,
			mean,
			sd,
			agree,
			disagree: agree.map((n, k) => (n < agreement.share * models.length && !Number.isNaN(mean[k]!) ? 1 : 0)),
			regions: table.regions.map(({ key, cells: n, means }) => ({ key, cells: n, means: models.map((m) => means[m] ?? NaN) })),
			layers: once(async () => {
				if (variable === 'tas') return perModel('pattern');
				const [change, baseline] = await Promise.all([perModel('change'), perModel('baseline')]);
				// mm/day per °C over mm/day. Where one model is too dry, none has a percentage: the mean says where.
				return change.map((layer, m) => layer.map((value, k) => (Number.isNaN(mean[k]!) ? NaN : (100 * value) / baseline[m]![k]!)));
			})
		};
	}

	const entryOf = (variable: Variable, season: Season) => {
		const entry = manifest.fields.find((f) => f.variable === variable && f.season === season);
		if (!entry) throw new Error(`the pack has no ${variable} for ${season}`);
		return entry;
	};
	const annual = entryOf('tas', 'annual');
	// Every field is on this grid; each store repeats the coordinates, for other readers.
	const [lon, lat] = await Promise.all([read(annual.store, 'lon'), read(annual.store, 'lat')]);
	const grid = gridFromCoordinates(lon as Float64Array, lat as Float64Array);
	const fields = new Map(manifest.fields.map((entry) => [entry, once(() => open(entry, grid.nlon * grid.nlat))]));

	return {
		identity: { name: manifest.name, sha256: pack.sha256 },
		manifest,
		grid,
		models,
		first: await fields.get(annual)!(),
		field: async (variable, season) => fields.get(entryOf(variable, season))!()
	};
}
