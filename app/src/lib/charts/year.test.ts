import { expect, test } from 'vitest';
import { plumeRows, seriesRows } from './data';
import { yearMarker } from './year';

const years = [2000, 2001, 2002, 2003];

test('the optional year marker takes the exact median or the nearest visible end', () => {
	const rows = plumeRows(years, [1, 0, 1.123456789, 3], [], [2001, 2002]);
	expect(yearMarker(rows, undefined)).toBeUndefined();
	expect(yearMarker(rows, 2002)).toEqual({ requested: 2002, year: 2002, values: [{ label: 'Median', value: 1.123456789 }] });
	expect(yearMarker(rows, 2000, 'This pathway')).toEqual({ requested: 2000, year: 2001, values: [{ label: 'This pathway', value: 0 }] });
	expect(yearMarker(rows, 2003)?.year).toBe(2002);
});

test('a series marker retains individual contributions and missing values, in legend order', () => {
	const rows = seriesRows(years, [
		{ label: 'a', values: [1, 2, 3, 4] },
		{ label: 'b', values: [4, 5, -2, 7] },
		{ label: 'c', values: [2, 3, NaN, 5] }
	], [2001, 2002]);
	expect(yearMarker(rows, 2010)).toEqual({
		requested: 2010, year: 2002,
		values: [{ label: 'a', value: 3 }, { label: 'b', value: -2 }, { label: 'c', value: NaN }]
	});
});

test('no marker on an empty or categorical chart, or for an invalid year', () => {
	expect(yearMarker([], 2020)).toBeUndefined();
	expect(yearMarker(seriesRows(['year'], [{ label: 'a', values: [1] }]), 2000)).toBeUndefined();
	const rows = plumeRows(years, years, []);
	for (const year of [NaN, Infinity, 2000.5]) expect(yearMarker(rows, year)).toBeUndefined();
});
