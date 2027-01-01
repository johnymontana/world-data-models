// The gas pack against its source, and the sums and places the page shows.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { describeLicence } from '../packs/licence';
import { GasTable, gasFormat, otherShare, placeOf, sumOf, type Context, type GasYear } from './gases';

const pack = (path: string) => readFileSync(new URL(`../../../../packs/emissions-by-gas/${path}`, import.meta.url), 'utf8');
const text = pack('emissions.csv');
const manifest = JSON.parse(pack('manifest.json'));
const entry = manifest.files.find((f: { path: string }) => f.path === 'emissions.csv');
const context: Context = JSON.parse(pack('context.json'));
const table = new GasTable(text);

const [head, ...rows] = text
	.trimEnd()
	.split('\n')
	.map((line) => line.split(','));
const cell = (row: string[], column: string) => row[head!.indexOf(column)]!;

/** Half a unit in the third significant digit: what rounding can have taken off a published value. */
const halfStep = (published: string) => (Number(published) === 0 ? 0 : 0.5 * 10 ** (Math.floor(Math.log10(Number(published)) + 1e-9) - 2));

test('the gases add up to the dataset’s own total, for every country and year, within its rounding to three significant digits', () => {
	const { CH4, N2O } = context.metric.gwp100;
	expect(rows).toHaveLength(208 * 276);
	const wrong = rows.filter((row) => {
		const [co2, ch4, n2o, fgases, total] = ['co2_kt', 'ch4_kt_co2e', 'n2o_kt_co2e', 'fgases_kt_co2e', 'total_kt_co2e'].map((c) => cell(row, c)) as [string, string, string, string, string];
		// The CO2 equivalents of CH4 and N2O are exact multiples of rounded masses.
		const slack = halfStep(co2) + CH4 * halfStep(cell(row, 'ch4_kt')) + N2O * halfStep(cell(row, 'n2o_kt')) + halfStep(fgases) + halfStep(total);
		return !(Math.abs(Number(co2) + Number(ch4) + Number(n2o) + Number(fgases) - Number(total)) <= slack * (1 + 1e-9));
	});
	expect(wrong).toEqual([]);
});

/** Looked up in the source file, not in the pack: national total without land use, country reports first, in kt of the gas. */
const TEN: [code: string, gas: 'CH4' | 'N2O', year: number, published: string][] = [
	['NZL', 'CH4', 2025, '1280.0'],
	['NZL', 'N2O', 2025, '24.6'],
	['ETH', 'CH4', 2020, '3700.0'],
	['ETH', 'N2O', 2020, '104.0'],
	['IND', 'CH4', 1990, '18000.0'],
	['IND', 'N2O', 1990, '157.0'],
	['USA', 'CH4', 2005, '28500.0'],
	['USA', 'N2O', 2005, '1690.0'],
	['URY', 'CH4', 1850, '29.8'],
	['URY', 'N2O', 1850, '0.406']
];

test('ten values are those of the source file', () => {
	for (const [code, gas, year, published] of TEN) {
		const row = rows.find((r) => r[0] === code && r[1] === String(year))!;
		expect(Number(cell(row, `${gas.toLowerCase()}_kt`)), `${code} ${gas} ${year}`).toBe(Number(published));
		expect(Number(cell(row, `${gas.toLowerCase()}_kt_co2e`)), `${code} ${gas} ${year}`).toBeCloseTo(Number(published) * context.metric.gwp100[gas], 6);
	}
});

// The file is 77 MB, so CI compares with the values above. To compare those with the file itself:
// PRIMAP_CSV=/path/to/the.csv npm test -- gases
test.skipIf(!process.env.PRIMAP_CSV)('the ten values, looked up in the pinned source file', () => {
	const source = readFileSync(process.env.PRIMAP_CSV!, 'utf8');
	expect(createHash('sha256').update(source).digest('hex')).toBe(entry.source.upstream_sha256);
	const lines = source.split('\n');
	const columns = lines[0]!.replaceAll('"', '').split(',');
	for (const [code, gas, year, published] of TEN) {
		const line = lines.filter((l) => l.startsWith(`"PRIMAP-hist_v2.8_final","HISTCR","derived","${code}","${gas}","${gas} * gigagram / yr","M.0.EL",`));
		expect(line).toHaveLength(1);
		expect(line[0]!.split(',')[columns.indexOf(String(year))]).toBe(published);
	}
});

test('the manifest names version, DOI, licence and the choices, and the pack stays under the plan’s size', () => {
	expect(entry.source).toMatchObject({ doi: '10.5281/zenodo.22876287', version: expect.stringContaining('v2.8') });
	expect(entry.licence.spdx).toBe('CC-BY-NC-SA-4.0');
	expect(entry.attribution).toContain('https://doi.org/10.5281/zenodo.22876287');
	expect(Object.keys(entry.choices)).toEqual(expect.arrayContaining(['source_priority', 'category', 'land_use', 'metric', 'years']));
	const bytes = manifest.files.reduce((t: number, f: { bytes: number }) => t + f.bytes, 0);
	// docs/PLAN.md section 7: 10–25 MB for all national emissions and energy data.
	expect(bytes).toBeLessThan(10e6);
});

test('the uncertainty is the range that the dataset’s own paper gives for national totals without land use', () => {
	// Gütschow et al. 2016, 10.5194/essd-8-571-2016, Table 10, row 0EL.
	expect(context.uncertainty.dataset).toMatchObject({ source: 'guetschow-2016', co2: [8.4, 14], ch4: [45, 55], n2o: [35, 65], fgases: [20, 20], total: [20, 30] });
	const { sources } = manifest.files.find((f: { path: string }) => f.path === 'context.json');
	expect(sources['guetschow-2016']).toMatchObject({ doi: '10.5194/essd-8-571-2016', licence: { spdx: 'CC-BY-3.0' } });
});

test('gas amounts distinguish zero, missing and positive values below the rounding threshold', () => {
	const tenths = gasFormat(1);
	expect(tenths(0)).toBe('0');
	expect(tenths(NaN)).toBe('–');
	expect(tenths(0.0329)).toBe('<0.05');
	expect(tenths(0.05)).toBe('0.1');
	expect(tenths(1.27)).toBe('1.3');
	expect(gasFormat(0)(0.382)).toBe('<0.5');
	expect(gasFormat(6)(0.0000005)).toBe('0.000001');
});

test('shares and places', () => {
	const row = (co2: number, ch4: number, fgases = NaN): GasYear => ({ year: 2025, co2e: { co2, ch4, n2o: 0, fgases }, total: co2 + ch4, mass: { co2: 0, ch4: 0, n2o: 0 } });
	expect(sumOf(row(1, 3))).toBe(4);
	expect(otherShare(row(1, 3))).toBe(0.75);
	expect(otherShare(row(1, 2, 1))).toBe(0.75);
	const all = new Map([['A', row(9, 1)], ['B', row(1, 3)], ['C', row(2, 6)], ['D', row(0, 1)]]);
	expect(['A', 'B', 'C', 'D'].map((c) => placeOf(c, all, otherShare))).toEqual([4, 2, 2, 1]);
	expect(placeOf('A', all, (r) => r.total)).toBe(1);
	expect(placeOf('E', all, otherShare)).toBeNull();
});

test('a missing series is missing and not zero; the world and the EU have no place; an unknown country has no rows', () => {
	expect(table.rows('ETH').at(-1)!.co2e.fgases).toBeNaN();
	expect(table.rows('NZL').at(-1)!.co2e.fgases).toBe(1.27);
	expect(table.latest().size).toBe(206);
	expect(table.latest().has('WLD') || table.latest().has('EU27')).toBe(false);
	expect(table.rows('PSE')).toEqual([]);
});

test('the download is the country’s rows with metric, licence and citation on each', () => {
	const lines = table.toCsv('NZL', context.metric.label, entry, describeLicence(entry).label).trimEnd().split('\n');
	expect(lines).toHaveLength(277);
	expect(lines[0]).toBe(`${head!.join(',')},co2e_metric,licence,citation`);
	for (const line of lines.slice(1)) {
		expect(line).toMatch(/^NZL,/);
		expect(line).toContain('"GWP100, IPCC AR6","CC BY-NC-SA 4.0 · non-commercial use only, share-alike","Gütschow');
	}
});
