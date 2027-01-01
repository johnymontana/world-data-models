import { expect, test } from 'vitest';
import { contains, parseMultiPolygon, wrapLongitude } from './geometry';
import { outline } from './regions';

test('WKT polygons are read with their holes, and points are found in them', () => {
	const shape = parseMultiPolygon('POLYGON((0 0, 10 0, 10 10, 0 10, 0 0), (4 4, 6 4, 6 6, 4 6, 4 4))');
	expect(shape).toHaveLength(1);
	expect(shape[0]).toHaveLength(2);
	expect([contains(shape, 1, 1), contains(shape, 5, 5), contains(shape, 11, 5), contains(shape, 5, -1)]).toEqual([true, false, false, false]);
	const pair = parseMultiPolygon('MULTIPOLYGON(((170 -10,180 -10,180 1e1,170 10,170 -10)),((-180 -10,-170 -10,-170 10,-180 10,-180 -10)))');
	expect([contains(pair, 175, 0), contains(pair, -175, 0), contains(pair, 0, 0)]).toEqual([true, true, false]);
	expect(() => parseMultiPolygon('POINT(1 2)')).toThrow('not a polygon');
});

test('longitudes wrap to -180..180', () => {
	expect([190, 360, -190, 15].map(wrapLongitude)).toEqual([-170, 0, 170, 15]);
});

test('outlines leave out the edges along the antimeridian and at the poles', () => {
	const cap = parseMultiPolygon('POLYGON((-180 -90, 0 -90, 180 -90, 180 -60, 0 -60, -180 -60, -180 -90))');
	expect(outline({ shape: cap }).geometry.coordinates).toEqual([[[180, -60], [0, -60], [-180, -60]]]);
});
