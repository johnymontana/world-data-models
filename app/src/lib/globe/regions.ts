// The IPCC AR6 reference regions: read from the `atlas` store, drawn, and looked up by position.

import type { Feature, MultiLineString, Position } from 'geojson';
import { asset } from '$app/paths';
import { bundleCredits } from '../runtime/pack';
import type { StoreSpec } from '../runtime';
import { openStore, sharedConstellation } from '../runtime/shared';
import { parseMultiPolygon, type MultiPolygon } from './geometry';

export interface Region {
	/** The IPCC acronym, `MED`. */
	key: string;
	name: string;
	/** `Land`, `Ocean` or `Land-Ocean`. */
	surface: string;
	shape: MultiPolygon;
}

/**
 * The atlas with outlines and shared borders, as a read-only bundle. Every page
 * that opens the atlas passes this, because the first to open it decides for
 * the whole tab; the coordinator's standard atlas, from packs/atlas, has neither.
 */
export async function atlasSpec(): Promise<StoreSpec> {
	const url = asset('bundles/atlas-native.json');
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	const { sha256, build } = (await response.json()) as { sha256: string; build?: unknown };
	const manifest = bundleCredits(build, 'atlas-native');
	return { name: 'atlas', kind: 'bundle-readonly', worker: 'reference', source: { type: 'bundle', url: asset('bundles/atlas-native.rl'), sha256, placeholder: manifest.placeholder === true, report: { url, sha256, manifest } } };
}

const REGIONS = `MATCH (r:Region)
RETURN r.key AS key, r.name AS name, r.surface AS surface, r.geom AS geom
ORDER BY key`;

/** Shown on the page next to its answer. */
export const NEIGHBOURS = `MATCH (:Region {key: $key})-[:TOUCHES]-(n:Region)
RETURN DISTINCT n.key AS key, n.name AS name
ORDER BY name`;

export async function loadRegions(): Promise<Region[]> {
	const store = await openStore('atlas', await atlasSpec());
	if (store.status !== 'ready') throw new Error(`the atlas store is ${store.status}: ${store.detail}`);
	const { rows } = await sharedConstellation().query('atlas', REGIONS);
	if (rows.length === 0 || rows.some((r) => typeof r.geom !== 'string')) throw new Error('the open atlas store has no region outlines; reload this page');
	return rows.map((r) => ({ key: r.key as string, name: readable(r.name as string), surface: r.surface as string, shape: parseMultiPolygon(r.geom as string) }));
}

export async function neighboursOf(key: string): Promise<{ key: string; name: string }[]> {
	const { rows } = await sharedConstellation().query('atlas', NEIGHBOURS, { key });
	return rows.map((r) => ({ key: r.key as string, name: readable(r.name as string) }));
}

/** In the atlas a dot ends an initial in N.Pacific-Ocean but separates words in Equatorial.Pacific-Ocean. */
export function readable(name: string): string {
	return name
		.replaceAll('-', ' ')
		.replace(/([A-Za-z]+)\.(?=\S)/g, (_, word: string) => word + (word.length === 1 ? '. ' : ' '))
		.replace('&', ' & ');
}

/**
 * A shape's outline as lines, without the edges that only close it along the
 * antimeridian or at a pole: those are artefacts of writing it on a flat map.
 */
export function outline({ shape }: Pick<Region, 'shape'>): Feature<MultiLineString> {
	const lines: Position[][] = [];
	const artificial = (a: Position, b: Position) =>
		(Math.abs(a[0]!) === 180 && a[0] === b[0]) || (Math.abs(a[1]!) === 90 && a[1] === b[1]);
	for (const ring of shape.flat()) {
		let line: Position[] = [];
		for (let k = 1; k < ring.length; k += 1) {
			const [from, to] = [ring[k - 1]!, ring[k]!];
			if (artificial(from, to)) {
				if (line.length) lines.push(line);
				line = [];
			} else {
				if (!line.length) line.push(from);
				line.push(to);
			}
		}
		if (line.length) lines.push(line);
	}
	return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } };
}
