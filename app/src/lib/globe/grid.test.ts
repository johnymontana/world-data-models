import { expect, test } from 'vitest';
import { bilinear, cellAt, gridFromCoordinates } from './grid';

const range = (n: number, first: number, step: number) => Array.from({ length: n }, (_, k) => first + k * step);
const LON = range(36, 5, 10);

test('a global grid is accepted with centres or edges on the poles, in either row order', () => {
	expect(gridFromCoordinates(LON, range(18, -85, 10))).toMatchObject({ nlat: 18, lat0: -85, dlat: 10 });
	expect(gridFromCoordinates(LON, range(18, 85, -10)).dlat).toBe(-10);
	expect(gridFromCoordinates(LON, range(19, -90, 10)).nlat).toBe(19);
	expect(gridFromCoordinates(LON, range(19, 90, -10)).nlat).toBe(19);
});

test('latitudes of the right span in the wrong place are refused', () => {
	for (const lat of [range(18, 5, 10), range(18, -175, 10), range(19, 0, 10), range(18, -80, 10)]) {
		expect(() => gridFromCoordinates(LON, lat)).toThrow('centred on the equator');
	}
	expect(() => gridFromCoordinates(LON, range(17, -80, 10))).toThrow('reach both poles');
	expect(() => gridFromCoordinates(range(35, 5, 10), range(18, -85, 10))).toThrow('wrap the globe');
});

test('cells wrap at the seam, and a missing cell neither shows nor bleeds', () => {
	const grid = gridFromCoordinates(range(4, 45, 90), range(2, -45, 90));
	expect(cellAt(grid, -1, 89)).toEqual({ i: 3, j: 1 });
	expect(cellAt(grid, 359, 89)).toEqual({ i: 3, j: 1 });
	const field = Float32Array.from([1, 1, 1, 3, 1, 1, 1, 3]);
	expect(bilinear(field, grid, 0, 0)).toBe(2);
	field[3] = field[7] = NaN;
	expect(bilinear(field, grid, 10, 0)).toBe(1);
	expect(bilinear(field, grid, -10, 0)).toBeNaN();
});
