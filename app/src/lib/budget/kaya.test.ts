import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { co2Of, combinedGrowth, FACTORS, factorsOf, growthBetween, isComplete, isRate, lmdi, logMean, periodsWithin, project, recentSpan, yearsAbove, type CompleteYear, type Factors } from './kaya';
import { sum } from './budget';
import { parseCountries, parseHighestFuel } from './packs';

const pack = (path: string) => readFileSync(new URL(`../../../../packs/emissions-history/${path}`, import.meta.url), 'utf8');
const countries = parseCountries(pack('countries.csv'), pack('names.csv'));
const total = (f: Factors) => FACTORS.reduce((t, k) => t + f[k], 0);
const year = (y: number, population: number, gdp: number, energy: number, co2: number): CompleteYear => ({ year: y, population, gdp, energy, co2, consumptionCo2: NaN });

test('the logarithmic mean', () => {
	expect(logMean(5, 5)).toBe(5);
	expect(logMean(Math.E, 1)).toBeCloseTo(Math.E - 1, 14);
	expect(logMean(1, Math.E)).toBeCloseTo(Math.E - 1, 14);
	// Continuous where the plain quotient would lose its digits.
	expect(logMean(1 + 1e-13, 1)).toBeCloseTo(1, 12);
	expect(() => logMean(0, 1)).toThrow();
});

test('LMDI-I on a case worked by hand', () => {
	// Population doubles, GDP per person doubles, energy per GDP halves, CO2 per energy is unchanged: CO2 goes from 100 to 200.
	const before = year(2000, 10, 100, 1000, 100);
	const after = year(2010, 20, 400, 2000, 200);
	const parts = lmdi(before, after);
	// L(200, 100) = 100 / ln 2, so a doubling is worth exactly +100 and a halving −100.
	// tolerance budget/lmdi-by-hand: 5e-11
	expect(parts.population).toBeCloseTo(100, 10);
	// tolerance budget/lmdi-by-hand: 5e-11
	expect(parts.affluence).toBeCloseTo(100, 10);
	// tolerance budget/lmdi-by-hand: 5e-11
	expect(parts.energyIntensity).toBeCloseTo(-100, 10);
	// tolerance budget/lmdi-by-hand: 5e-11
	expect(parts.carbonIntensity).toBeCloseTo(0, 10);
});

test('the parts add up to the change for every country, over its whole record and its last decade', () => {
	let checked = 0;
	for (const { rows, code } of countries) {
		const complete = rows.filter(isComplete);
		for (const [a, b] of [[complete[0]!, complete.at(-1)!], recentSpan(complete)] as const) {
			const residual = Math.abs(total(lmdi(a, b)) - (b.co2 - a.co2));
			// tolerance budget/no-residual: 1e-9
			expect(residual, `${code} ${a.year}–${b.year}`).toBeLessThan(1e-9 * Math.max(a.co2, b.co2));
			checked += 1;
		}
	}
	expect(checked).toBe(2 * countries.length);
});

test('exchanging the two years changes only the signs', () => {
	const [a, b] = recentSpan(countries.find((c) => c.code === 'IND')!.rows.filter(isComplete));
	const [there, back] = [lmdi(a, b), lmdi(b, a)];
	for (const f of FACTORS) expect(there[f]).toBeCloseTo(-back[f], 8);
});

test('the four factors multiply to the emissions', () => {
	// tolerance budget/kaya-identity: 5e-13
	for (const { rows } of countries) for (const row of rows.filter(isComplete)) expect(co2Of(factorsOf(row)) / row.co2).toBeCloseTo(1, 12);
	// An assertion for each of thousands of years: 0.4 to 0.9 s at a load average of 17 to 33 on 4 cores, and up to 4 s at 27 to 55.
	// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 77 to 84 ms at a one-minute load of 1.28 to 1.34.
}, 15_000);

test('the pack: world, EU and countries by ISO3, with the units it says', () => {
	expect(countries.map((c) => c.code).slice(0, 2)).toEqual(['WLD', 'EU27']);
	expect(countries.slice(2).every((c) => /^[A-Z]{3}$/.test(c.code))).toBe(true);
	const world = countries[0]!.rows.filter(isComplete).at(-1)!;
	expect(world.year).toBe(2022);
	const f = factorsOf(world);
	// World energy of 611 EJ over 8.02 billion people is 76 GJ each; fossil fuels emit 56 to 100 g a MJ, and a fifth of the supply emits none.
	expect((f.affluence * f.energyIntensity) / 1000).toBeCloseTo(76.2, 1);
	expect(f.carbonIntensity).toBeGreaterThan(50);
	expect(f.carbonIntensity).toBeLessThan(75);
});

test('periods cover the span without gaps, cut at decades that have data', () => {
	expect(periodsWithin([1980, 1990, 2000, 2010, 2015, 2020, 2022], 1980, 2022)).toEqual([[1980, 1990], [1990, 2000], [2000, 2010], [2010, 2022]]);
	expect(periodsWithin([2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022], 2016, 2021)).toEqual([[2016, 2021]]);
	expect(periodsWithin([1992, 2000, 2010, 2022], 1992, 2022)).toEqual([[1992, 2000], [2000, 2010], [2010, 2022]]);
});

test('growth rates reproduce the change they came from, and multiply', () => {
	const rates: Factors = { population: 0.01, affluence: 0.02, energyIntensity: -0.02, carbonIntensity: -0.01 };
	expect(combinedGrowth(rates)).toBeCloseTo(1.01 * 1.02 * 0.98 * 0.99 - 1, 14);
	const { years, values } = project({ year: 2025, co2: 100 }, { population: 0.1, affluence: 0, energyIntensity: 0, carbonIntensity: 0 }, 2027);
	expect(years).toEqual([2025, 2026, 2027]);
	values.forEach((v, i) => expect(v).toBeCloseTo([100, 110, 121][i]!, 10));
	const [a, b] = recentSpan(countries[0]!.rows.filter(isComplete));
	expect([a.year, b.year]).toEqual([2010, 2022]);
	expect(project(a, growthBetween(a, b), 2022).values.at(-1)! / b.co2).toBeCloseTo(1, 12);
});

test('a rate is usable only as a number within ±20 % a year', () => {
	for (const good of [-20, -0.5, 0, 20]) expect(isRate(good), `${good}`).toBe(true);
	for (const bad of [-250, -100, -20.1, 20.1, 1000, 1e9, NaN, Infinity, null, undefined]) expect(isRate(bad), `${bad}`).toBe(false);
	// The defaults must be usable, for every country.
	for (const { rows, code } of countries) {
		const growth = growthBetween(...recentSpan(rows.filter(isComplete)));
		for (const f of FACTORS) expect(isRate(Number((100 * growth[f]).toFixed(2))), `${code} ${f}`).toBe(true);
	}
});

test('a factor that would vanish or turn negative is refused, not projected', () => {
	const rates = (population: number): Factors => ({ population, affluence: 0, energyIntensity: 0, carbonIntensity: 0 });
	for (const bad of [-1, -1.5, -2.5, NaN]) expect(() => project({ year: 2025, co2: 100 }, rates(bad), 2050), `${bad}`).toThrow(/100 %/);
	// Two factors below −100 % would multiply to a positive step.
	expect(() => project({ year: 2025, co2: 100 }, { ...rates(-2.5), affluence: -2.5 }, 2050)).toThrow(/100 %/);
	expect(project({ year: 2025, co2: 100 }, rates(-0.2), 2050).values.every((v) => v > 0)).toBe(true);
});

test('years with more CO2 per energy than coke are found', () => {
	const fuel = parseHighestFuel(pack('coal.csv'));
	expect(fuel.name).toBe('coke');
	// 113.67 kg of CO2 per million Btu.
	expect(fuel.intensity).toBeCloseTo(113.67 / 1.05505585262, 1);
	// 1e12 MJ and Mt: 108 and 107 g per MJ.
	expect(yearsAbove([year(2000, 1, 1, 1e12, 108), year(2001, 1, 1, 1e12, 107)], fuel.intensity)).toEqual([2000]);
	const of = (code: string) => yearsAbove(countries.find((c) => c.code === code)!.rows.filter(isComplete), fuel.intensity);
	expect(of('KWT')).toContain(1991);
	expect(of('EST')).toContain(2022);
	expect(of('GNQ')).toContain(1995);
	for (const code of ['WLD', 'EU27', 'USA', 'CHN', 'IND']) expect(of(code), code).toEqual([]);
});

test('the flagged rows and countries are as many as the docs say', () => {
	const { intensity } = parseHighestFuel(pack('coal.csv'));
	const complete = countries.map((c) => c.rows.filter(isComplete));
	const flagged = complete.map((rows) => yearsAbove(rows, intensity).length);
	const counts = [sum(flagged), sum(complete.map((rows) => rows.length)), flagged.filter((n) => n > 0).length, intensity];
	expect(counts).toEqual([250, 6727, 34, 107.7]);
	for (const path of ['docs/features/carbon-budget.md', 'packs/emissions-history/README.md']) {
		const text = readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
		const said = /In (\d+) of the (\d+) [^.]*?in (\d+) countries, [^.]*? is above ([\d.]+) g\/MJ/.exec(text);
		expect(said?.slice(1).map(Number), path).toEqual(counts);
	}
});
