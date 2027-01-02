// The basemap: a background and Natural Earth's 1:110m land and coastline,
// served from this origin. No tiles, glyphs or sprites, so the map asks no
// other host for anything. It is a placeholder for the PMTiles basemap the plan
// describes; static/basemap/manifest.json says so and records the sources.
//
// Both files are read through the verified reader and handed to the map as
// objects: given a URL, the map would fetch them itself and check nothing.

import type { GeoJSON } from 'geojson';
import type { StyleSpecification } from 'maplibre-gl';
import { VerifiedPack } from '../packs/verified';

/** Shown where no field is drawn, also in dry places. Neutral greys, darker than the pale middle of the ramps, whose dark ends are coloured, so a gap cannot pass for a value. */
export const OCEAN = '#4d4d4d';
export const LAND = '#777777';

/** The field goes below this layer, so coastlines and region outlines stay readable on top of the colours. */
export const ABOVE_FIELD = 'coastline';
export const BASEMAP_CREDIT = 'Basemap: Natural Earth 1:110m (placeholder)';

const EMPTY: GeoJSON = { type: 'FeatureCollection', features: [] };

export interface Basemap {
	land: GeoJSON;
	coastline: GeoJSON;
}

export async function loadBasemap(manifestUrl: string): Promise<Basemap> {
	const pack = await VerifiedPack.open(manifestUrl);
	const read = async (file: string) => JSON.parse(await pack.text(file)) as GeoJSON;
	const [land, coastline] = await Promise.all([read('ne_110m_land.geojson'), read('ne_110m_coastline.geojson')]);
	return { land, coastline };
}

/**
 * The whole style, with empty sources: `land`, `coastline`, `regions` and
 * `region`, filled with `setData` as their files arrive. So the map is ready
 * without any of them, and a file that fails costs its own layer only.
 */
export function mapStyle(): StyleSpecification {
	const source = () => ({ type: 'geojson' as const, data: EMPTY });
	return {
		version: 8,
		projection: { type: 'globe' },
		sources: { land: source(), coastline: source(), regions: source(), region: source() },
		layers: [
			{ id: 'background', type: 'background', paint: { 'background-color': OCEAN } },
			{ id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': LAND } },
			{ id: 'coastline', type: 'line', source: 'coastline', paint: { 'line-color': '#1b2430', 'line-width': 0.9 } },
			{ id: 'regions', type: 'line', source: 'regions', paint: { 'line-color': '#1b2430', 'line-width': 0.8, 'line-dasharray': [3, 2] } },
			// Two lines, so that the chosen region stands out from dark and light colours alike.
			{ id: 'region-halo', type: 'line', source: 'region', paint: { 'line-color': '#ffffff', 'line-width': 5 } },
			{ id: 'region', type: 'line', source: 'region', paint: { 'line-color': '#111111', 'line-width': 2.5 } }
		]
	};
}
