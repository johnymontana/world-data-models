import { expect, test, vi } from 'vitest';
import type { FairRun } from '../models/fair/types';
import { Session } from './current';
import { clampYear, placeProblem, yearProblem, type Place } from './selection';

const region = { kind: 'region', key: 'MED', name: 'Mediterranean' } as const;
const point = { kind: 'point', name: 'Origin', lon: 0, lat: 0 } as const;

test('year and place survive new runs and browsing them never changes the path or starts a run', async () => {
	const run = {} as FairRun;
	const runner = vi.fn(async () => run);
	const session = new Session(runner);
	const paths = vi.fn();
	const years: number[] = [];
	const places: (Place | null)[] = [];
	session.current.subscribe(paths);
	session.year.subscribe((year) => years.push(year));
	session.place.subscribe((place) => places.push(place));
	await session.ensureRun();
	const before = session.current.get();
	for (let year = 2025; year <= 2100; year++) session.setYear(year);
	session.setYear(2100);
	session.setPlace(region);
	await session.ensureRun();
	expect(paths).toHaveBeenCalledTimes(3); // idle, running, ready
	expect(session.current.get()).toBe(before);
	expect(session.current.get().run).toBe(run);
	expect(runner).toHaveBeenCalledTimes(1);
	expect(years).toEqual([2050, ...Array.from({ length: 76 }, (_, i) => i + 2025)]);
	expect(places).toEqual([null, region]);

	const loading = session.select({ scenario: 'ssp126' });
	session.setYear(2080);
	session.setPlace(point);
	await loading;
	expect(session.year.get()).toBe(2080);
	expect(session.place.get()).toEqual(point);
	session.setPlace(null);
	expect(places).toEqual([null, region, point, null]);
	const another = new Session(runner);
	expect(another.year.get()).toBe(2050);
	expect(another.place.get()).toBeNull();
});

test('a range only limits what a page shows', () => {
	const session = new Session(vi.fn());
	session.setYear(2150);
	expect(clampYear(session.year.get(), 1850, 2100)).toBe(2100);
	expect(clampYear(session.year.get(), 1750, 2300)).toBe(2150);
	expect(clampYear(1800, 1850, 2100)).toBe(1850);
	expect(clampYear(2050, 2100, 2100)).toBe(2100);
	expect(session.year.get()).toBe(2150);
});

test('invalid years are refused with a reason and leave the view unchanged', () => {
	const session = new Session(vi.fn());
	for (const year of [undefined, null, '2025', true, 2025.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		const problem = yearProblem(year);
		expect(problem).toMatch(/whole year/);
		expect(() => session.setYear(year as number)).toThrow(problem!);
	}
	expect(session.year.get()).toBe(2050);
});

test('a place is an immutable reference, without a copy of the shape or other metadata', () => {
	const session = new Session(vi.fn());
	const source = { ...region, name: 'Mediterranean', shape: [[]] };
	session.setPlace(source);
	source.name = '';
	expect(session.place.get()).toEqual(region);
	expect(Object.isFrozen(session.place.get())).toBe(true);
	for (const place of [
		{ kind: 'city', key: 'paris', name: 'Paris' },
		{ kind: 'country', key: 'FRA', name: 'France' },
		{ ...point, lat: 90, lon: -180 },
		{ ...point, lat: -90, lon: 180 },
		{ ...point, lat: 32.8, lon: -79.9 }
	] as const) {
		expect(placeProblem(place)).toBeNull();
		session.setPlace(place);
		expect(session.place.get()).toEqual(place);
	}
});

test('invalid places are refused with a reason and no notification', () => {
	const session = new Session(vi.fn());
	const listener = vi.fn();
	session.setPlace(region);
	session.place.subscribe(listener);
	for (const value of [
		undefined, false, 0, 'MED', [], {}, { ...region, kind: 'airport' },
		{ ...region, key: '' }, { ...region, key: '  ' }, { ...region, key: 1 },
		{ kind: 'country', name: 'France' }, { kind: 'city', key: 'paris' }, { ...point, name: '\t' },
		{ ...region, lat: 1 }, { ...point, key: 'MED' }, { kind: 'point', name: 'Origin' },
		...[NaN, Infinity, -Infinity, '0', null, 180.01, -180.01].map((lon) => ({ ...point, lon })),
		...[NaN, Infinity, -Infinity, '0', null, 90.01, -90.01].map((lat) => ({ ...point, lat }))
	]) {
		const problem = placeProblem(value);
		expect(problem).toBeTruthy();
		expect(() => session.setPlace(value as Place)).toThrow(problem!);
	}
	expect(session.place.get()).toEqual(region);
	expect(listener).toHaveBeenCalledTimes(1);
});
