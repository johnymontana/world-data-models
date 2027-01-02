// The pack's defaults against the tables they were worked out from.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CITED, defaultsOf, parseCases } from './packs';
import { logGamma } from './survival';
import { simulate } from './turnover';

const dir = join(import.meta.dirname, '../../../../packs/stock-turnover');
const text = (name: string) => readFileSync(join(dir, name), 'utf8');
const rows = (name: string) =>
	text(name)
		.trim()
		.split('\n')
		.slice(1)
		.map((line) => line.split(','));
const { cases, start } = parseCases(text('cases.json'));
const [cars, coal] = cases as [(typeof cases)[0], (typeof cases)[0]];

test('every default names a source with a licence', () => {
	const { sources } = JSON.parse(text('manifest.json')).files.find((f: { path: string }) => f.path === 'cases.json');
	for (const c of cases) {
		for (const key of CITED) {
			expect(sources[c[key].source].licence.spdx).toBe('CC-BY-4.0');
			expect(c[key].value).toBeGreaterThan(0);
			expect(c[key].note).not.toBe('');
		}
	}
});

test('the coal units are cited by the DOI of the PUDL data release, not of its software, which has another licence', () => {
	// DataCite: 10.5281/zenodo.25027267 is a dataset, version v2026.12.0, CC-BY-4.0.
	const doi = '10.5281/zenodo.25027267';
	const { files } = JSON.parse(text('manifest.json'));
	const entry = (path: string) => files.find((f: { path: string }) => f.path === path);
	const table = entry('coal-retirements.csv');
	const inCases = entry('cases.json').sources['pudl-eia860m'];
	expect([table.source.doi, inCases.doi]).toEqual([doi, doi]);
	for (const { url, version } of [table.source, inCases]) {
		expect(version).toBe('v2026.12.0');
		expect(url).toContain(`/${version}/`);
	}
	for (const { attribution } of [table, inCases, entry('cases.json')]) expect(attribution).toContain(`https://doi.org/${doi},`);
});

test('car lifetimes are the averages of the table of 31 countries', () => {
	const fits = rows('car-lifetimes.csv').map(([, mean, shape]) => [Number(mean), Number(shape)] as const);
	expect(fits).toHaveLength(31);
	const count = (limit: number) => fits.filter(([, shape]) => shape === limit).length;
	expect(cars.spread.note).toContain('limited to 2–6');
	expect(cars.spread.note).toContain(`Of ${fits.length} fits, ${count(2) + count(6)} reached a limit (${count(2)} at 2 and ${count(6)} at 6)`);
	const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
	expect(average(fits.map(([mean]) => mean)).toFixed(1)).toBe(String(cars.meanLifetime.value));
	const sd = (mean: number, shape: number) => mean * Math.sqrt(Math.exp(logGamma(1 + 2 / shape) - 2 * logGamma(1 + 1 / shape)) - 1);
	expect(average(fits.map(([mean, shape]) => sd(mean, shape))).toFixed(1)).toBe(String(cars.spread.value));
});

test('the spread of coal lifetimes is that of the US units in the table, by capacity', () => {
	const months = (at: string) => Number(at.slice(0, 4)) * 12 + Number(at.slice(5));
	const units = rows('coal-retirements.csv').map(([opened, retired, mw]) => ({ age: (months(retired!) - months(opened!)) / 12, mw: Number(mw) }));
	const total = units.reduce((t, u) => t + u.mw, 0);
	const mean = units.reduce((t, u) => t + u.age * u.mw, 0) / total;
	const sd = Math.sqrt(units.reduce((t, u) => t + u.mw * (u.age - mean) ** 2, 0) / total);
	expect(sd.toFixed(1)).toBe(String(coal.spread.value));
	expect(coal.spread.note).toContain(`${units.length} coal units`);
});

test('the defaults give back the emissions they were divided from', () => {
	// 2.6 Gt from cars and 10.2 Gt from coal power, to the digits the sources print.
	expect((simulate(defaultsOf(cars, start)).emissions[0]! / 1000).toFixed(1)).toBe('2.6');
	expect((simulate(defaultsOf(coal, start)).emissions[0]! / 1000).toFixed(1)).toBe('10.2');
});
