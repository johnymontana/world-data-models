// A global, regular longitude/latitude grid and how to sample it.
//
// Values sit at cell centres: column i is centred on `lon0 + i * dlon` and
// covers half a step either side, and likewise for rows. Longitude wraps, so
// the grid may start anywhere (0..360 and -180..180 both work); latitude does
// not, so a point poleward of the last row's centre takes that row's value.
//
// The fragment shader in field-layer.ts does the same arithmetic. Keeping the
// two in step is what lets the probe check the picture against numbers.

export interface LonLatGrid {
	nlon: number;
	nlat: number;
	/** Centre of column 0, degrees east. */
	lon0: number;
	/** Column step in degrees; positive. */
	dlon: number;
	/** Centre of row 0, degrees north. */
	lat0: number;
	/** Row step in degrees; negative when row 0 is the northernmost. */
	dlat: number;
}

const TOLERANCE = 1e-6;

/** The grid described by two coordinate arrays, or an error if it is not regular and global. */
export function gridFromCoordinates(lon: ArrayLike<number>, lat: ArrayLike<number>): LonLatGrid {
	const step = (values: ArrayLike<number>, name: string) => {
		const first = values[0];
		const second = values[1];
		if (first === undefined || second === undefined) throw new Error(`${name} needs at least two values`);
		const d = second - first;
		for (let i = 2; i < values.length; i += 1) {
			if (Math.abs(values[i]! - values[i - 1]! - d) > TOLERANCE) throw new Error(`${name} is not evenly spaced`);
		}
		return { first, d };
	};
	const x = step(lon, 'lon');
	const y = step(lat, 'lat');
	const grid = { nlon: lon.length, nlat: lat.length, lon0: x.first, dlon: x.d, lat0: y.first, dlat: y.d };
	if (grid.dlon <= 0 || Math.abs(grid.dlon * grid.nlon - 360) > TOLERANCE) throw new Error('lon does not wrap the globe');
	// Either cell edges or cell centres may sit on the poles; both cover the sphere.
	const span = Math.abs(grid.dlat) * grid.nlat;
	if (Math.abs(span - 180) > TOLERANCE && Math.abs(span - 180 - Math.abs(grid.dlat)) > TOLERANCE) {
		throw new Error('lat does not reach both poles');
	}
	// The span alone would accept a grid shifted off the sphere, such as 0.5..179.5.
	const last = grid.lat0 + (grid.nlat - 1) * grid.dlat;
	if (Math.abs(grid.lat0) > 90 + TOLERANCE || Math.abs(last) > 90 + TOLERANCE || Math.abs(grid.lat0 + last) > TOLERANCE) {
		throw new Error('lat is not centred on the equator');
	}
	return grid;
}

const wrap = (i: number, n: number) => ((i % n) + n) % n;
const clamp = (j: number, n: number) => Math.min(Math.max(j, 0), n - 1);

/** Position in cell units: integers are cell centres. Not yet wrapped or clamped. */
const fractional = (grid: LonLatGrid, lon: number, lat: number) => ({
	u: (lon - grid.lon0) / grid.dlon,
	v: (lat - grid.lat0) / grid.dlat
});

/** The cell that contains a point. */
export function cellAt(grid: LonLatGrid, lon: number, lat: number): { i: number; j: number } {
	const { u, v } = fractional(grid, lon, lat);
	return { i: wrap(Math.floor(u + 0.5), grid.nlon), j: clamp(Math.floor(v + 0.5), grid.nlat) };
}

export function cellCentre(grid: LonLatGrid, i: number, j: number): { lon: number; lat: number } {
	return { lon: grid.lon0 + i * grid.dlon, lat: grid.lat0 + j * grid.dlat };
}

/** The value of the cell that contains a point (NaN if missing). */
export function nearest(field: Float32Array, grid: LonLatGrid, lon: number, lat: number): number {
	const { i, j } = cellAt(grid, lon, lat);
	return field[j * grid.nlon + i] ?? NaN;
}

/**
 * Bilinear interpolation between the four surrounding cell centres. A point in
 * a missing (NaN) cell is missing, so coverage follows cell edges exactly.
 * Elsewhere missing neighbours are left out and the remaining weights
 * rescaled, so a value next to a gap is never dragged towards it.
 */
export function bilinear(field: Float32Array, grid: LonLatGrid, lon: number, lat: number): number {
	if (Number.isNaN(nearest(field, grid, lon, lat))) return NaN;
	const { u, v } = fractional(grid, lon, lat);
	const i0 = Math.floor(u);
	const j0 = Math.floor(v);
	const fx = u - i0;
	const fy = v - j0;
	let sum = 0;
	let weight = 0;
	for (const [di, dj, w] of [
		[0, 0, (1 - fx) * (1 - fy)],
		[1, 0, fx * (1 - fy)],
		[0, 1, (1 - fx) * fy],
		[1, 1, fx * fy]
	] as const) {
		const value = field[clamp(j0 + dj, grid.nlat) * grid.nlon + wrap(i0 + di, grid.nlon)]!;
		if (Number.isNaN(value)) continue;
		sum += w * value;
		weight += w;
	}
	return sum / weight;
}
