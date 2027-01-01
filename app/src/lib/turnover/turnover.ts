// A stock of long-lived equipment, year by year. Pure: no fetching, no FaIR, no Svelte.
//
//   sales          N(t) = D(t) − Σ N(t−a)·φ(a)   over ages a ≥ 1, never below zero
//   fossil stock   F(t) = Σ N(t−a)·(1 − s(t−a))·φ(a)   over a ≥ 0, φ(0) = 1
//   emissions      E(t) = F(t) × intensity
//
// D is the number in use that is wanted, s the clean share of a year's sales
// and φ the share still in use at age a (./survival). With early retirement,
// fossil units leave at a chosen age from the first year of the change on: φ is
// then zero from that age for them, and unchanged for clean units.
//
// The stock starts in a steady state: for a whole lifetime before the first
// year, sales have been constant and all fossil.

import { survivalCurve } from './survival';

/** The last year before anything changes: "today". */
export const BASE_YEAR = 2026;
export const LAST_YEAR = 2100;

export type Shape = 'step' | 'linear' | 's-curve';

export interface Equipment {
	/** Years. */
	meanLifetime: number;
	/** Standard deviation of the lifetime, years; 0 to the mean. */
	spread: number;
	/** In use in the base year, in the case's unit. */
	stock: number;
	/** Mt CO2 a year for each unit of fossil stock in use. */
	intensity: number;
	/** Growth of the number in use, % a year. */
	growth: number;
}

/** What differs from carrying on: nulls for nothing. */
export interface Change {
	clean: { by: number; shape: Shape } | null;
	/** Fossil units retire on reaching this age, years. */
	retireAt: number | null;
}

export const NO_CHANGE: Change = { clean: null, retireAt: null };

/** The stock of the base year is followed by year of sale for units younger than this; older ones are added up. */
const FOLLOWED = 20;

export interface Vintage {
	/** Calendar year of sale. The first entry also holds everything sold before. */
	sold: number;
	/** In use in each year of the result. */
	inUse: Float64Array;
}

export interface Turnover {
	/** BASE_YEAR..LAST_YEAR. */
	years: number[];
	demand: number[];
	sales: number[];
	/** Clean share of the year's sales, 0 to 1. */
	cleanSales: number[];
	fossil: number[];
	clean: number[];
	/** True where more survives than is wanted: nothing is sold and the stock is above demand. */
	surplus: boolean[];
	/** Mt CO2 a year. */
	emissions: number[];
	/** The part of `emissions` from units sold up to the base year. */
	fromToday: number[];
	/** In use, clean and fossil together, by year of sale, oldest first. */
	vintages: Vintage[];
	/**
	 * Mt CO2 that the stock of the base year emits after that year if every unit
	 * lives out its normal life, to the last one.
	 */
	committed: number;
}

/** Clean share of sales in a year: 0 in the base year, 1 from `by` on. */
export function cleanShare(year: number, clean: Change['clean']): number {
	if (!clean) return 0;
	if (year >= clean.by) return 1;
	if (clean.shape === 'step' || year <= BASE_YEAR) return 0;
	const x = (year - BASE_YEAR) / (clean.by - BASE_YEAR);
	return clean.shape === 'linear' ? x : x * x * (3 - 2 * x);
}

/** Survivors below this share of their vintage are not followed into the base year. */
const GONE = 1e-15;
/** Rounding, as a share of demand: a shortfall of sales below it is not a surplus. */
const ROUNDING = 1e-12;

export function simulate(equipment: Equipment, change: Change = NO_CHANGE): Turnover {
	const { meanLifetime, spread, stock, intensity, growth } = equipment;
	if (!(stock >= 0 && intensity >= 0 && growth > -100)) throw new Error('the stock and its emissions cannot be negative');
	if (change.clean && !(change.clean.by > BASE_YEAR)) throw new Error(`sales can be fully clean from ${BASE_YEAR + 1} at the earliest`);
	if (change.retireAt !== null && !(change.retireAt >= 1)) throw new Error('early retirement needs an age of at least one year');

	const survival = survivalCurve(meanLifetime, spread);
	const steps = LAST_YEAR - BASE_YEAR;
	const phi: number[] = [];
	for (let age = 0; ; age += 1) {
		const share = survival(age);
		if (share < GONE) break;
		phi.push(share);
	}
	/** The oldest age in the steady state. */
	const oldest = phi.length - 1;
	for (let age = oldest + 1; age <= oldest + steps; age += 1) phi.push(survival(age));

	let lifetime = 0;
	for (let age = 0; age <= oldest; age += 1) lifetime += phi[age]!;
	const steadySales = stock / lifetime;

	const years = Array.from({ length: steps + 1 }, (_, i) => BASE_YEAR + i);
	const demand = years.map((_, i) => stock * (1 + growth / 100) ** i);
	const cleanSales = years.map((y) => cleanShare(y, change.clean));
	const sales = years.map(() => 0);
	const fossil = years.map(() => 0);
	const clean = years.map(() => 0);
	const fromToday = years.map(() => 0);
	const surplus = years.map(() => false);

	const early = change.retireAt ?? Infinity;

	// Today's stock: all fossil, the same number of each age. Oldest first.
	const old = Array.from({ length: FOLLOWED + 1 }, (_, k): Vintage => ({ sold: BASE_YEAR - FOLLOWED + k, inUse: new Float64Array(years.length) }));
	for (let i = 0; i <= steps; i += 1) {
		let total = 0;
		for (let ageThen = oldest; ageThen >= 0; ageThen -= 1) {
			const age = ageThen + i;
			if (i > 0 && age >= early) continue;
			const alive = steadySales * phi[age]!;
			old[FOLLOWED - Math.min(ageThen, FOLLOWED)]!.inUse[i]! += alive;
			total += alive;
		}
		fossil[i] = total;
		fromToday[i] = total * intensity;
	}
	sales[0] = steadySales;

	const later: Vintage[] = [];
	for (let i = 1; i <= steps; i += 1) {
		for (let j = 1; j < i; j += 1) {
			const alive = sales[j]! * phi[i - j]!;
			const cleanAlive = alive * cleanSales[j]!;
			const fossilAlive = i - j >= early ? 0 : alive * (1 - cleanSales[j]!);
			later[j - 1]!.inUse[i] = cleanAlive + fossilAlive;
			clean[i]! += cleanAlive;
			fossil[i]! += fossilAlive;
		}
		const wanted = demand[i]! - clean[i]! - fossil[i]!;
		surplus[i] = wanted < -ROUNDING * demand[i]!;
		const sold = Math.max(0, wanted);
		sales[i] = sold;
		clean[i]! += sold * cleanSales[i]!;
		fossil[i]! += sold * (1 - cleanSales[i]!);
		const inUse = new Float64Array(years.length);
		inUse[i] = sold;
		later.push({ sold: years[i]!, inUse });
	}

	// Σ over later years of Σ over the ages reached = Σ over ages of (years that reach it)·φ(age).
	let yearsLeft = 0;
	for (let age = 1; age < phi.length; age += 1) yearsLeft += Math.min(age, oldest + 1) * phi[age]!;

	return {
		years,
		demand,
		sales,
		cleanSales,
		fossil,
		clean,
		surplus,
		emissions: fossil.map((f) => f * intensity),
		fromToday,
		vintages: [...old, ...later],
		committed: steadySales * yearsLeft * intensity
	};
}

/** Running total from the year after the base year; zero in the base year. */
export function cumulative(values: readonly number[]): number[] {
	let total = 0;
	return values.map((v, i) => (i === 0 ? 0 : (total += v)));
}

/** The first year in which `values` is at or below `limit` and stays there; null if never. */
export function staysBelow(years: readonly number[], values: readonly number[], limit: number): number | null {
	let from: number | null = null;
	for (const [i, v] of values.entries()) {
		if (v > limit) from = null;
		else from ??= years[i]!;
	}
	return from;
}

/** Runs of years, for a sentence: 2027–2031, 2040. */
export function spans(years: readonly number[], marked: readonly boolean[]): string {
	const found: [number, number][] = [];
	for (const [i, year] of years.entries()) {
		if (!marked[i]) continue;
		const last = found.at(-1);
		if (last && last[1] === year - 1) last[1] = year;
		else found.push([year, year]);
	}
	return found.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}

/** Years of sale shown as one colour. The first holds everything older. */
const GROUPS = [BASE_YEAR - FOLLOWED, BASE_YEAR - 10, BASE_YEAR, BASE_YEAR + 10, BASE_YEAR + 20, BASE_YEAR + 30, LAST_YEAR];

/** The stock by year of sale, in a few groups, for a stacked chart. */
export function vintageGroups({ vintages, years }: Turnover): { label: string; values: number[] }[] {
	return GROUPS.map((to, g) => {
		const from = g === 0 ? -Infinity : GROUPS[g - 1]! + 1;
		const values = years.map(() => 0);
		for (const v of vintages) if (v.sold >= from && v.sold <= to) v.inUse.forEach((n, i) => (values[i]! += n));
		return { label: g === 0 ? `Sold up to ${to}` : `Sold ${from}–${to}`, values };
	});
}
