// The Kaya identity and its decomposition. Pure arithmetic.
//
//   C  =  P  ×  G/P  ×  E/G  ×  C/E
//
// C: CO2, P: population, G: GDP, E: energy. After Kaya (1990). It holds by
// construction: each denominator cancels the numerator before it.

import type { KayaYear } from './packs';

export const FACTORS = ['population', 'affluence', 'energyIntensity', 'carbonIntensity'] as const;
export type Factor = (typeof FACTORS)[number];
export type Factors = Record<Factor, number>;

export const FACTOR_INFO: Record<Factor, { label: string; unit: string }> = {
	population: { label: 'Population', unit: 'people' },
	affluence: { label: 'GDP per person', unit: 'int-$ (2011) per person' },
	energyIntensity: { label: 'Energy per GDP', unit: 'MJ per int-$' },
	carbonIntensity: { label: 'CO₂ per energy', unit: 'g CO₂ per MJ' }
};

/** A year with everything the identity needs. */
export type CompleteYear = KayaYear & { gdp: number; energy: number };
export const isComplete = (row: KayaYear): row is CompleteYear => Number.isFinite(row.gdp) && Number.isFinite(row.energy) && row.gdp > 0 && row.energy > 0 && row.co2 > 0;

/** From people, int-$, MJ and Mt. Their product is emissions in grams: 10¹² times `co2`. */
export const factorsOf = ({ population, gdp, energy, co2 }: CompleteYear): Factors => ({
	population,
	affluence: gdp / population,
	energyIntensity: energy / gdp,
	carbonIntensity: (co2 * 1e12) / energy
});

/**
 * Years whose CO2 per energy, averaged over all the energy a country uses, is
 * above `intensity`, that of a fuel high in carbon. The likely reason is that the
 * CO2 and the energy, which come from different sources, do not cover the same
 * things. It is a sign, not a proof: no physical limit is claimed.
 */
export const yearsAbove = (rows: readonly CompleteYear[], intensity: number): number[] => rows.filter((r) => factorsOf(r).carbonIntensity > intensity).map((r) => r.year);

/** Emissions in Mt from the four factors. */
export const co2Of = (f: Factors): number => (f.population * f.affluence * f.energyIntensity * f.carbonIntensity) / 1e12;

/** The logarithmic mean, L(a, b) = (a − b) / (ln a − ln b), and a where they are equal. */
export function logMean(a: number, b: number): number {
	if (!(a > 0 && b > 0)) throw new Error('the logarithmic mean needs two positive numbers');
	// log1p keeps the quotient accurate when a and b are close.
	const x = (a - b) / b;
	return x === 0 ? a : (b * x) / Math.log1p(x);
}

/**
 * Additive LMDI-I: the change in CO2 between two years, in Mt, split among the
 * factors,
 *
 *   ΔC_x = L(C₁, C₀) · ln(x₁ / x₀)
 *
 * with no residual: the parts add up to C₁ − C₀. Ang (2005), "The LMDI approach
 * to decomposition analysis: a practical guide", Energy Policy 33, 867–871,
 * https://doi.org/10.1016/j.enpol.2003.10.010.
 */
export function lmdi(before: CompleteYear, after: CompleteYear): Factors {
	const weight = logMean(after.co2, before.co2);
	const [a, b] = [factorsOf(before), factorsOf(after)];
	return Object.fromEntries(FACTORS.map((f) => [f, weight * Math.log(b[f] / a[f])])) as Factors;
}

/** Split a span into at most about one period a decade, at years that have data. */
export function periodsWithin(years: readonly number[], from: number, to: number): [number, number][] {
	const inside = years.filter((y) => y >= from && y <= to);
	const cuts = inside.filter((y) => y === from || y === to || (y % 10 === 0 && y - from >= 5 && to - y >= 5));
	return cuts.slice(1).map((y, i) => [cuts[i]!, y]);
}

/** Average growth of each factor, as a fraction a year: (x₁ / x₀)^(1/n) − 1. */
export function growthBetween(before: CompleteYear, after: CompleteYear): Factors {
	const n = after.year - before.year;
	if (!(n > 0)) throw new Error('growth needs two different years, in order');
	const [a, b] = [factorsOf(before), factorsOf(after)];
	return Object.fromEntries(FACTORS.map((f) => [f, (b[f] / a[f]) ** (1 / n) - 1])) as Factors;
}

/** The fastest growth or decline a factor may be given, in percent a year. Every country's past averages are well inside. */
export const MAX_RATE = 20;

/** Whether a typed rate, in percent a year, can be projected. An empty field cannot. */
export const isRate = (percent: number | null | undefined): percent is number => typeof percent === 'number' && Math.abs(percent) <= MAX_RATE;

/** Growth of emissions when each factor grows at its own rate: Π(1 + g) − 1. */
export const combinedGrowth = (growth: Factors): number => FACTORS.reduce((product, f) => product * (1 + growth[f]), 1) - 1;

/** Emissions from `base` onwards at constant growth rates, one value a year, the base year first. */
export function project(base: { year: number; co2: number }, growth: Factors, to: number): { years: number[]; values: number[] } {
	const step = 1 + combinedGrowth(growth);
	if (!FACTORS.every((f) => growth[f] > -1) || !Number.isFinite(step)) throw new Error('a factor cannot shrink by 100 % or more a year');
	const years = Array.from({ length: to - base.year + 1 }, (_, i) => base.year + i);
	return { years, values: years.map((_, i) => base.co2 * step ** i) };
}

/** The complete year closest to ten years before the last one, and the last one: the span the default growth rates are taken over. */
export function recentSpan(rows: readonly CompleteYear[]): [CompleteYear, CompleteYear] {
	const last = rows.at(-1)!;
	const away = (row: CompleteYear) => Math.abs(last.year - 10 - row.year);
	const first = rows.slice(0, -1).reduce((best, row) => (away(row) < away(best) ? row : best));
	return [first, last];
}
