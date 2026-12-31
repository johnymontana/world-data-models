// The spike's basemap: a background and Natural Earth's 1:110m land and
// coastline, served from this origin. No tiles, glyphs or sprites, so the map
// asks no other host for anything. Sources are recorded in
// static/basemap/manifest.json.

import type { StyleSpecification } from 'maplibre-gl';

/** Shown where no field is drawn. Greens, so that a gap can never pass for a colour of the blue-to-red ramp. */
export const OCEAN = '#2f4a3c';
export const LAND = '#5a7a5c';

/** Both URLs must be absolute: the map's worker cannot resolve relative ones. */
export function basemapStyle(urls: { land: string; coastline: string }): StyleSpecification {
	return {
		version: 8,
		projection: { type: 'globe' },
		sources: {
			land: { type: 'geojson', data: urls.land },
			coastline: { type: 'geojson', data: urls.coastline }
		},
		layers: [
			{ id: 'background', type: 'background', paint: { 'background-color': OCEAN } },
			{ id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': LAND } },
			// Field layers go below this one, so coastlines stay readable on top of the colours.
			{ id: 'coastline', type: 'line', source: 'coastline', paint: { 'line-color': '#1b2430', 'line-width': 0.9 } }
		]
	};
}

export const COASTLINE_LAYER = 'coastline';
