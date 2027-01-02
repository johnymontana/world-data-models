import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { contains, parseMultiPolygon, wrapLongitude } from './geometry';
import { outline, readable } from './regions';

test('only initials keep their full stops in the atlas region names', () => {
	const data = readFileSync(join(import.meta.dirname, '../../../static/packs/atlas/nodes.Region.jsonl'), 'utf8');
	const names = new Map<string, string>();
	for (const row of data.trim().split('\n')) {
		const { key, name } = JSON.parse(row) as { key: string; name: string };
		const shown = readable(name);
		expect(shown).not.toMatch(/[a-z]\.|\.\S|-|\S&|&\S/);
		expect(shown.match(/\b[A-Z]\./g)).toEqual(name.match(/\b[A-Z]\./g));
		names.set(key, shown);
	}
	expect(names.size).toBe(58);
	expect(names.get('EPO')).toBe('Equatorial Pacific Ocean');
	expect(names.get('EAO')).toBe('Equatorial Atlantic Ocean');
	expect(names.get('EIO')).toBe('Equatorial Indian Ocean');
	expect(names.get('NPO')).toBe('N. Pacific Ocean');
	expect(names.get('NWN')).toBe('N. W. North America');
	expect(names.get('WCE')).toBe('West & Central Europe');
});

test('WKT polygons are read with their holes, and points are found in them', () => {
	const shape = parseMultiPolygon('POLYGON((0 0, 10 0, 10 10, 0 10, 0 0), (4 4, 6 4, 6 6, 4 6, 4 4))');
	expect(shape).toHaveLength(1);
	expect(shape[0]).toHaveLength(2);
	expect([contains(shape, 1, 1), contains(shape, 5, 5), contains(shape, 11, 5), contains(shape, 5, -1)]).toEqual([true, false, false, false]);
	const pair = parseMultiPolygon('MULTIPOLYGON(((170 -10,180 -10,180 1e1,170 10,170 -10)),((-180 -10,-170 -10,-170 10,-180 10,-180 -10)))');
	expect([contains(pair, 175, 0), contains(pair, -175, 0), contains(pair, 0, 0)]).toEqual([true, true, false]);
	expect(() => parseMultiPolygon('POINT(1 2)')).toThrow('not a polygon');
});

test('a region drawn up to a pole contains the pole, at any longitude, and no other region does', () => {
	for (const sign of [1, -1]) {
		const cap = parseMultiPolygon(`POLYGON((-180 ${sign * 90}, 180 ${sign * 90}, 180 ${sign * 60}, -180 ${sign * 60}, -180 ${sign * 90}))`);
		const band = parseMultiPolygon(`POLYGON((-180 ${sign * 60}, 180 ${sign * 60}, 180 0, -180 0, -180 ${sign * 60}))`);
		for (const lon of [-180, -90, 0, 12, 179.9]) {
			expect([contains(cap, lon, sign * 90), contains(band, lon, sign * 90)]).toEqual([true, false]);
			// On the shared border exactly one of the two has the point.
			expect(contains(cap, lon, sign * 60)).not.toBe(contains(band, lon, sign * 60));
		}
	}
});

test('longitudes wrap to -180..180', () => {
	expect([190, 360, -190, 15].map(wrapLongitude)).toEqual([-170, 0, 170, 15]);
});

test('outlines leave out the edges along the antimeridian and at the poles', () => {
	const cap = parseMultiPolygon('POLYGON((-180 -90, 0 -90, 180 -90, 180 -60, 0 -60, -180 -60, -180 -90))');
	expect(outline({ shape: cap }).geometry.coordinates).toEqual([[[180, -60], [0, -60], [-180, -60]]]);
});
