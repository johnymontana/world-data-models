import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parseCsv as parseObservationCsv } from '../observations/pack';
import { cumulative, emittedBetween, exceededIn, fairEdits, memberPeaks, nonCo2Species, pathway, remainingBudget, RESIDUAL, runsOutAt, sum, tcrePeak, warmingFrom } from './budget';
import { parseBudgets, parseCsv, parseGlobal, parseHeadline, parseWarming, type GlobalYear } from './packs';

const pack = (path: string) => readFileSync(new URL(`../../../../packs/${path}`, import.meta.url), 'utf8');
const budgets = parseBudgets(pack('ar6-budgets/budgets.json'));
const history = parseGlobal(pack('emissions-history/global.csv'));
const warming = parseWarming(pack('emissions-history/warming.csv'));
const headline = parseHeadline(pack('emissions-history/warming-headline.json'));

/** 10 Gt a year, 8 fossil and 2 land use, except 4 + 1 in 2026. */
const made: GlobalYear[] = [2020, 2021, 2022, 2023, 2024, 2025, 2026].map((year) => ({
	year,
	fossil: year === 2026 ? 4 : 8,
	landUse: year === 2026 ? 1 : 2,
	total: year === 2026 ? 5 : 10,
	projected: year === 2026
}));

test('the pack holds AR6 Table SPM.2, written out here from the report', () => {
	expect(budgets.likelihoods).toEqual([17, 33, 50, 67, 83]);
	expect(budgets.ar6.from).toBe(2020);
	// tolerance budget/ar6-table: 0
	expect(budgets.ar6.budgets).toEqual({ '1.5': [900, 650, 500, 400, 300], '1.7': [1450, 1050, 850, 700, 550], '2.0': [2300, 1700, 1350, 1150, 900] });
	// tolerance budget/ar6-table: 0
	expect(budgets.tcre).toEqual({ best: 0.45, low: 0.27, high: 0.63 });
});

test('what is left is the assessed budget minus the emissions of the years since', () => {
	expect(emittedBetween(made, 2020, 2022)).toBe(30);
	// tolerance budget/ar6-table: 0
	expect(remainingBudget(budgets.ar6, '1.5', 50, made, 2020)).toBe(500);
	expect(remainingBudget(budgets.ar6, '1.5', 50, made, 2027)).toBe(500 - 65);
	expect(remainingBudget(budgets.update, '1.5', 83, made, 2027)).toBe(30 - 5);
	expect(() => remainingBudget(budgets.ar6, '1.5', 60, made, 2027)).toThrow(/60 %/);
	expect(() => remainingBudget(budgets.ar6, '1.5', 50, made, 2029)).toThrow(/2020–2028/);
});

test('the AR6 budget carried to 2027 is within 7 GtCO2 of the Global Carbon Budget’s own, rounded, figure', () => {
	// Global Carbon Budget 2026 preprint (10.5194/essd-2026-895), lines 2098–2120.
	// AR6 budgets in GtCO2 from the start of 2027 at 50% likelihood.
	// tolerance budget/carried-forward: 0
	expect(budgets.gcb.ar6).toEqual({ '1.5': 210, '1.7': 560, '2.0': 1060 });
	// Theirs takes off the CO2 absorbed by cement, about 0.7 GtCO2 in each of six years, and is rounded to 5 GtC.
	for (const limit of ['1.5', '1.7', '2.0'] as const) {
		// tolerance budget/carried-forward: 7
		expect(Math.abs(remainingBudget(budgets.ar6, limit, 50, history, 2027) - budgets.gcb.ar6[limit])).toBeLessThan(7);
	}
});

test('the historical total is inside the AR6 likely range for 1850–2019', () => {
	// tolerance budget/historical-emissions: 240
	expect(Math.abs(emittedBetween(history, 1850, 2019) - 2390)).toBeLessThan(240);
});

test('the year a budget runs out', () => {
	expect(runsOutAt(100, 40, 2027)).toBe(2029.5);
	expect(runsOutAt(0, 40, 2027)).toBeNull();
	expect(runsOutAt(-5, 40, 2027)).toBeNull();
	expect(runsOutAt(5, 0, 2027)).toBe(Infinity);
});

test('a linear pathway falls by equal steps to zero', () => {
	const { years, values } = pathway(40, { shape: 'linear', cutsFrom: 2027, netZero: 2030 }, 2027, 2032);
	expect(years).toEqual([2027, 2028, 2029, 2030, 2031, 2032]);
	// Four steps of 10 from 40 in 2026.
	values.forEach((v, i) => expect(v).toBeCloseTo([30, 20, 10, 0, 0, 0][i]!, 12));
});

test('a delay holds emissions until the cuts start', () => {
	const { values } = pathway(40, { shape: 'linear', cutsFrom: 2029, netZero: 2030 }, 2027, 2031);
	expect(values).toEqual([40, 40, 20, 0, 0]);
	expect(() => pathway(40, { shape: 'linear', cutsFrom: 2030, netZero: 2030 }, 2027, 2031)).toThrow(/before net zero/);
});

test('an exponential pathway falls by the same share each year, to the residual', () => {
	const { values } = pathway(40, { shape: 'exponential', cutsFrom: 2027, netZero: 2050 }, 2027, 2050);
	const ratio = RESIDUAL ** (1 / 24);
	expect(values[0]! / 40).toBeCloseTo(ratio, 12);
	expect(values[22]! / values[21]!).toBeCloseTo(ratio, 12);
	expect(values[22]! * ratio).toBeCloseTo(40 * RESIDUAL, 12);
	expect(values[23]).toBe(0);
});

test('cumulative totals, and the year they pass the budget', () => {
	expect(cumulative([3, 2, 1])).toEqual([3, 5, 6]);
	expect(exceededIn([2027, 2028, 2029], [3, 2, 1], 4)).toBe(2028);
	expect(exceededIn([2027, 2028, 2029], [3, 2, 1], 5)).toBe(2029);
	expect(exceededIn([2027, 2028, 2029], [3, 2, 1], 6)).toBeNull();
	expect(exceededIn([2027], [3], -1)).toBe(2027);
});

test('TCRE turns CO2 into warming', () => {
	// tolerance budget/tcre: 0
	expect(warmingFrom(2000, { best: 0.45, low: 0.27, high: 0.63 })).toEqual({ best: 0.9, low: 0.54, high: 1.26 });
	// 10/2 for the rest of 2025, 5 for 2026, 90 to come: 100 Gt.
	const peak = tcrePeak({ year: 2025, mean: 1.4 }, made, [60, 30], budgets.tcre);
	expect(peak.co2).toBe(100);
	// tolerance budget/tcre: 5e-13
	expect(peak.best).toBeCloseTo(1.445, 12);
	// tolerance budget/tcre: 5e-13
	expect(peak.low).toBeCloseTo(1.427, 12);
	// tolerance budget/tcre: 5e-13
	expect(peak.high).toBeCloseTo(1.463, 12);
});

test('warming so far is the mean of three methods, and the headline beside it is the paper’s own', () => {
	expect(warming.at(-1)).toEqual({ year: 2025, mean: 1.38 });
	// Forster et al. (2026), Table 6 and section 8.1: 1.37 [1.1 to 1.7] °C.
	expect(headline).toMatchObject({ year: 2025, best: 1.37, low: 1.1, high: 1.7 });
});

test('the observations page quotes the same headline, in the same words', () => {
	const rows = parseObservationCsv(pack('observations/data/human-induced-warming-igcc.csv'));
	const [year, value, lower, upper] = [headline.year, headline.best, headline.low, headline.high].map(String);
	expect(rows).toContainEqual({ from: year, to: year, value, lower, upper, definition: headline.definition });
	const { files } = JSON.parse(pack('observations/manifest.json')) as { files: { id: string; uncertainty: string }[] };
	expect(files.find((f) => f.id === 'human-induced-warming-igcc')!.uncertainty).toMatch(/^Likely range/);
});

test('FaIR gets the record from 2022, then the pathway split like the last year', () => {
	const future = { years: [2027, 2028], values: [4, 2] };
	const [fossil, land] = fairEdits(made, future, 2030);
	expect(fossil).toMatchObject({ kind: 'replace', species: 'CO2 FFI', from: 2022 });
	expect(land).toMatchObject({ kind: 'replace', species: 'CO2 AFOLU', from: 2022 });
	if (fossil!.kind !== 'replace' || land!.kind !== 'replace') throw new Error('not a replacement');
	expect(fossil!.values).toEqual([8, 8, 8, 8, 4, 3.2, 1.6, 0, 0]);
	expect(sum(land!.values)).toBeCloseTo(4 * 2 + 1 + 6 * 0.2, 12);
	expect(() => fairEdits(made, { years: [2028], values: [1] }, 2030)).toThrow(/follow on/);
});

test('each member’s own peak', () => {
	const members = Float64Array.from([0, 1, 3, 2, 0, 4, 1, 9]);
	expect([...memberPeaks(members, [2025, 2026, 2027, 2028], 2026, 2027)]).toEqual([3, 4]);
	expect(() => memberPeaks(members, [2025, 2026, 2027, 2028], 2026, 2029)).toThrow(/not within/);
});

test('non-CO2 species leave out CO2, natural forcing and precursors without a forcing of their own', () => {
	expect(nonCo2Species(['CO2 FFI', 'CO2', 'CH4', 'CO', 'Solar', 'Volcanic', 'Ozone', 'Equivalent effective stratospheric chlorine'])).toEqual(['CH4', 'Ozone']);
});

test('CSV rows are read by column name, and a broken row is refused', () => {
	expect(parseCsv('a,b\n1,\n2,x\n')).toEqual([{ a: '1', b: '' }, { a: '2', b: 'x' }]);
	expect(() => parseCsv('a,b\n1\n')).toThrow(/row 2/);
	expect(() => parseCsv('a\n"1"\n')).toThrow(/quoted/);
});

test('the packs say which licence and source each number has', () => {
	const files = JSON.parse(pack('emissions-history/manifest.json')).files as { path: string; attribution: string; licence: { spdx: string }; sources?: Record<string, { attribution: string; licence: { spdx: string } }> }[];
	const countries = files.find((f) => f.path === 'countries.csv')!;
	expect(countries.sources!.population!.licence.spdx).toBe('CC-BY-3.0-IGO');
	expect(countries.licence.spdx).toContain('CC-BY-3.0-IGO');
	expect(countries.attribution).toContain('World Population Prospects 2024');
	const ipcc = JSON.parse(pack('ar6-budgets/manifest.json')).files[0].sources['ipcc-ar6-wg1-spm'];
	// The quoted notice is in the front matter, not in the document the numbers come from.
	expect(ipcc.licence.text_found_in.url).toMatch(/FrontMatter\.pdf$/);
	expect(ipcc.licence.text_found_in.upstream_sha256).not.toBe(ipcc.upstream_sha256);
});
