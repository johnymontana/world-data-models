// A small local map. Each cell has the same footprint across the field
// and the road overlay. Longitude does not wrap at the edge of this grid.
import type { LonLatGrid } from '../globe/grid';
import { PRECIPITATION_CHANGE, SPREAD, TEMPERATURE_CHANGE, rampTexels, type Ramp } from '../globe/ramp';

export type Point = { lon: number; lat: number };
export type Road = { geom: string; kind: 'street' | 'bridge' | 'tunnel'; limit: number };
export interface Scene {
	grid: LonLatGrid;
	/** Display mask only. 0 is land, 1 is sea, 2 is other water with no ground height. */
	sea: Uint8Array;
	roads: Road[];
}
export interface Frame {
	start: Point;
	hospitals: Point[];
	depth: Float32Array;
	water: number;
	width: number;
	ratio: number;
	font: string;
}
export type Paint = Scene | Frame;
export type Picture = { bitmap: ImageBitmap; water: number };

// Use the blue half of the globe's RdBu, starting well away from white
// so even a flooded cell at zero depth is distinct from dry land.
export const DEPTH: Ramp = {
	stops: TEMPERATURE_CHANGE.slice(0, 4).reverse(),
	domain: [0, 3],
	ticks: [0, 1, 2, 3]
};
export const colour = {
	land: PRECIPITATION_CHANGE[4],
	sea: SPREAD[2],
	inland: SPREAD[4],
	street: SPREAD[5],
	closed: TEMPERATURE_CHANGE[9],
	paper: SPREAD[0],
	ink: PRECIPITATION_CHANGE[10]
};

// Index the RGBA lookup table as native words so each cell costs one store.
// No assumptions about byte order. Keep the scale fixed as the level changes.
const words = (stops: readonly string[], n: number) => new Uint32Array(rampTexels(stops, n).buffer);
const waterColours = words(DEPTH.stops, 256);
const [dry, sea, other] = words([colour.land, colour.sea, colour.inland], 3);

export function shade(rgba: Uint32Array, mask: Uint8Array, depth: Float32Array) {
	if (mask.length !== rgba.length || depth.length !== rgba.length) throw new Error('Coast grid and depth sizes differ');
	for (let i = 0; i < rgba.length; i++) {
		const d = depth[i]!;
		if (mask[i]) rgba[i] = mask[i] === 1 ? sea! : other!;
		else if (Number.isNaN(d)) rgba[i] = dry!;
		else rgba[i] = waterColours[Math.round(255 * Math.min(1, d / DEPTH.domain[1]))]!;
	}
}

export interface Pixel { x: number; y: number }

/** The origin is the north-west corner of cell (0, 0), half a cell from its centre. */
export function cellPoint(grid: LonLatGrid, { lon, lat }: Point): Pixel {
	return { x: (lon - grid.lon0) / grid.dlon + 0.5, y: (lat - grid.lat0) / grid.dlat + 0.5 };
}

/** Equirectangular at the centre latitude. Allow for a starting junction just outside the survey. */
export function viewport(grid: LonLatGrid, start: Point, width: number) {
	const { nlon, nlat, dlon, dlat, lat0 } = grid;
	const mid = lat0 + dlat * (nlat - 1) / 2;
	const aspect = -dlat / (dlon * Math.cos(mid * Math.PI / 180));
	const { x, y } = cellPoint(grid, start);
	const left = Math.min(0, x);
	const top = Math.min(0, y);
	const padding = 16;
	const dx = (width - 2 * padding) / (Math.max(nlon, x) - left);
	const dy = aspect * dx;
	const height = Math.ceil((Math.max(nlat, y) - top) * dy + 2 * padding);
	const x0 = padding - left * dx;
	const y0 = padding - top * dy;
	const project = (point: Point) => {
		const p = cellPoint(grid, point);
		return { x: x0 + p.x * dx, y: y0 + p.y * dy };
	};
	return { x0, y0, dx, dy, width, height, project };
}

/** Build paths in grid coordinates, once. Only the canvas transform changes on resize. */
export function appendLine(path: Pick<Path2D, 'moveTo' | 'lineTo'>, grid: LonLatGrid, wkt: string) {
	const match = /^\s*LINESTRING\s*\(([^()]+)\)\s*$/i.exec(wkt);
	const points = match?.[1]?.split(',');
	if (!points || points.length < 2) throw new Error('Expected a road line');
	for (const [i, pair] of points.entries()) {
		const [lon, lat] = pair.trim().split(/\s+/).map(Number);
		if (lon == null || lat == null || !Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error('Invalid road coordinates');
		const { x, y } = cellPoint(grid, { lon, lat });
		if (i === 0) path.moveTo(x, y);
		else path.lineTo(x, y);
	}
}

/** Three hospitals are close together. Move their labels, never their locations. */
export function labelPositions(points: Pixel[], start: Pixel, width: number, height: number) {
	const labels: Pixel[] = [];
	const near = (a: Pixel, b: Pixel, gap: number) => Math.hypot(a.x - b.x, a.y - b.y) < gap;
	for (const [index, point] of points.entries()) {
		// Try successively larger rings of possible label centres.
		for (let step = 0; step < 48; step++) {
			const r = 22 + 14 * Math.floor(step / 8);
			const angle = (step - 1) * Math.PI / 4;
			const p = { x: point.x + r * Math.cos(angle), y: point.y + r * Math.sin(angle) };
			if (p.x < 12 || p.y < 12 || p.x > width - 12 || p.y > height - 12) continue;
			if (near(p, start, 23) || labels.some((q) => near(p, q, 24)) || points.some((q) => near(p, q, 16))) continue;
			labels.push(p);
			break;
		}
		if (labels.length === index) labels.push(point);
	}
	return labels;
}
