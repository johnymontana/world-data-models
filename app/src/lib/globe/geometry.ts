// Shapes on the longitude-latitude plane.
//
// The reference regions are drawn on that plane: their edges are straight in
// longitude and latitude, and a region that crosses the antimeridian is split
// there. So plain planar tests are exact for them, poles included.

export type Ring = [number, number][];
/** Polygons, each an outer ring followed by its holes; rings repeat their first point. */
export type MultiPolygon = Ring[][];

/** Read WKT `POLYGON` or `MULTIPOLYGON` text. */
export function parseMultiPolygon(wkt: string): MultiPolygon {
	const match = /^\s*(MULTI)?POLYGON\s*(\(.*\))\s*$/is.exec(wkt);
	if (!match) throw new Error(`not a polygon: ${wkt.slice(0, 40)}`);
	const json = match[2]!.replace(/(-?[\d.]+(?:e[-+]?\d+)?)\s+(-?[\d.]+(?:e[-+]?\d+)?)/gi, '[$1,$2]').replaceAll('(', '[').replaceAll(')', ']');
	const parsed: unknown = JSON.parse(json);
	return (match[1] ? parsed : [parsed]) as MultiPolygon;
}

/** Whether a point with longitude in -180..180 is inside (even-odd rule; a point on an edge may go either way). */
export function contains(shape: MultiPolygon, lon: number, lat: number): boolean {
	let inside = false;
	for (const ring of shape.flat()) {
		for (let k = 1; k < ring.length; k += 1) {
			const [x1, y1] = ring[k - 1]!;
			const [x2, y2] = ring[k]!;
			if (y1 > lat !== y2 > lat && lon < x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
		}
	}
	return inside;
}

/** Longitude in -180..180. */
export const wrapLongitude = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
