import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { logGamma, survivalCurve, weibullFrom, weibullSurvival } from './survival';
import { BASE_YEAR, cleanShare, cumulative, LAST_YEAR, simulate, spans, staysBelow, vintageGroups, type Change, type Equipment, type Shape } from './turnover';

const golden = (name: string) =>
	readFileSync(join(import.meta.dirname, '../../../../validation/turnover', name), 'utf8')
		.trim()
		.split('\n')
		.slice(1)
		.map((line) => line.split(',').map(Number));
const relative = (got: number, want: number) => Math.abs(got - want) / Math.abs(want);
const cars: Equipment = { meanLifetime: 20, spread: 6, stock: 1000, intensity: 2, growth: 0 };

describe('survival', () => {
	test('the Weibull curve agrees with SciPy’s weibull_min.sf to 1e-10', () => {
		const rows = golden('weibull.csv');
		expect(rows.length).toBeGreaterThan(300);
		const worst = Math.max(...rows.map(([age, shape, scale, sf]) => relative(weibullSurvival(age!, { shape: shape!, scale: scale! }), sf!)));
		// tolerance turnover/weibull: 1e-10
		expect(worst).toBeLessThan(1e-10);
	});

	test('the curve found from a mean and a spread is the one SciPy gives those moments to', () => {
		for (const [shape, scale, mean, sd] of golden('moments.csv')) {
			// SciPy's sd for shape 1 can differ from the mean in its last digit, and may not exceed it.
			const found = weibullFrom(mean!, Math.min(sd!, mean!));
			// tolerance turnover/moments: 1e-10
			expect(relative(found.shape, shape!)).toBeLessThan(1e-10);
			// tolerance turnover/moments: 1e-10
			expect(relative(found.scale, scale!)).toBeLessThan(1e-10);
		}
	});

	test('the gamma function is right where it is known exactly', () => {
		expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.PI) / 2, 13);
		expect(logGamma(11)).toBeCloseTo(Math.log(3628800), 12);
	});

	test('a spread equal to the mean is exponential, and a spread of zero a fixed lifetime', () => {
		expect(weibullFrom(12.5, 12.5)).toEqual({ shape: 1, scale: 12.5 });
		const fixed = survivalCurve(15, 0);
		expect([0, 14, 15, 40].map(fixed)).toEqual([1, 1, 0, 0]);
	});

	test('impossible lifetimes are refused', () => {
		expect(() => weibullFrom(10, 11)).toThrow(/spread/);
		expect(() => survivalCurve(0, 0)).toThrow(/lifetime/);
	});
});

describe('the stock', () => {
	test('exponential survival: the fossil stock falls as F(T)·q^(t−T) once sales are clean, to 1e-10', () => {
		for (const mean of [3, 15, 46, 80]) {
			for (const shape of ['step', 'linear', 's-curve'] as Shape[]) {
				const by = 2040;
				const { fossil, years } = simulate({ ...cars, meanLifetime: mean, spread: mean }, { clean: { by, shape }, retireAt: null });
				const q = Math.exp(-1 / mean);
				const start = by - BASE_YEAR;
				// tolerance turnover/exponential: 1e-10
				for (let i = start; i < years.length; i += 1) expect(relative(fossil[i]!, fossil[start]! * q ** (i - start))).toBeLessThan(1e-10);
			}
		}
	});

	test('fixed lifetime: the fossil stock falls in a straight line to exactly zero L years after the last fossil sale', () => {
		for (const life of [7, 20, 46]) {
			const by = 2035;
			const last = by - 1 - BASE_YEAR;
			const { fossil } = simulate({ ...cars, meanLifetime: life, spread: 0 }, { clean: { by, shape: 'step' }, retireAt: null });
			// tolerance turnover/fixed-lifetime: 1e-10
			for (let j = 0; j < life; j += 1) expect(relative(fossil[last + j]!, cars.stock * (1 - j / life))).toBeLessThan(1e-10);
			expect(fossil[last + life - 1]).toBeGreaterThan(0);
			// tolerance turnover/fixed-lifetime: 0
			expect(fossil.slice(last + life).every((f) => f === 0)).toBe(true);
		}
	});

	test('clean and fossil stock add up to demand for 1,000 random settings, but for the years marked as surplus', () => {
		// A seeded generator (mulberry32), so that a failure can be repeated.
		let seed = 20270101;
		const random = () => {
			seed = (seed + 0x6d2b79f5) | 0;
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const between = (a: number, b: number) => a + (b - a) * random();
		let surplusYears = 0;
		let checked = 0;
		const wrong: object[] = [];
		for (let run = 0; run < 1000; run += 1) {
			const meanLifetime = between(2, 80);
			const shape = (['step', 'linear', 's-curve'] as const)[Math.floor(random() * 3)]!;
			const equipment: Equipment = { meanLifetime, spread: random() < 0.1 ? 0 : between(0.02, 1) * meanLifetime, stock: between(1, 5000), intensity: between(0, 10), growth: between(-10, 5) };
			const change: Change = { clean: random() < 0.2 ? null : { by: Math.floor(between(BASE_YEAR + 1, LAST_YEAR + 1)), shape }, retireAt: random() < 0.5 ? null : Math.floor(between(1, 61)) };
			const r = simulate(equipment, change);
			const byVintage = r.years.map(() => 0);
			for (const v of r.vintages) v.inUse.forEach((n, i) => (byVintage[i]! += n));
			for (let i = 0; i < r.years.length; i += 1) {
				const total = r.clean[i]! + r.fossil[i]!;
				const demand = r.demand[i]!;
				if (r.surplus[i]) surplusYears += 1;
				else checked += 1;
				const right = r.surplus[i] ? total > demand && r.sales[i] === 0 : relative(total, demand) < 2e-12 && r.sales[i]! >= 0;
				// Not an assertion for each of 75,000 years, which would take seconds.
				if (!right || relative(byVintage[i]!, total) > 1e-12) wrong.push({ equipment, change, year: r.years[i], total, demand });
			}
		}
		expect(wrong).toEqual([]);
		// Every year of every set was looked at, and both branches were really taken.
		expect(checked + surplusYears).toBe(75_000);
		expect(surplusYears).toBeGreaterThan(100);
		expect(checked).toBeGreaterThan(surplusYears);
		// It takes 3 to 6 s at a load average of 17 to 33 on 4 cores, and 6 to 28 s at 27 to 55.
		// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 387 to 773 ms at a one-minute load of 1.41 to 1.48.
	}, 90_000);

	test('the stock starts steady: without a change or growth nothing moves', () => {
		const r = simulate(cars);
		for (const f of r.fossil) expect(relative(f, 1000)).toBeLessThan(1e-12);
		for (const n of r.sales) expect(relative(n, r.sales[0]!)).toBeLessThan(1e-10);
		expect(r.clean.every((c) => c === 0)).toBe(true);
		expect(r.surplus.some(Boolean)).toBe(false);
	});

	test('committed emissions, worked by hand for a fixed lifetime of 3 years', () => {
		// 300 units aged 0, 1 and 2, 100 each, last 2, 1 and 0 more years: 300 unit-years at 2 Mt.
		const r = simulate({ meanLifetime: 3, spread: 0, stock: 300, intensity: 2, growth: 0 });
		expect(r.committed).toBeCloseTo(600, 9);
		expect(r.fromToday.slice(0, 4)).toEqual([600, 400, 200, 0].map((v) => expect.closeTo(v, 9)));
	});

	test('committed emissions are what today’s stock emits, and no change to sales alters them', () => {
		const plain = simulate(cars);
		const changed = simulate(cars, { clean: { by: 2030, shape: 'linear' }, retireAt: null });
		expect(changed.committed).toBe(plain.committed);
		// Nothing of a 20-year stock is left by 2100.
		expect(relative(cumulative(plain.fromToday).at(-1)!, plain.committed)).toBeLessThan(1e-10);
		// If every sale from the first year on is clean, they are all there is.
		const now = simulate(cars, { clean: { by: BASE_YEAR + 1, shape: 'step' }, retireAt: null });
		expect(relative(cumulative(now.emissions).at(-1)!, now.committed)).toBeLessThan(1e-10);
	});

	test('early retirement takes fossil units at the age and leaves clean ones', () => {
		const r = simulate(cars, { clean: { by: BASE_YEAR + 1, shape: 'step' }, retireAt: 10 });
		const oldest = (i: number) => r.vintages.filter((v) => v.inUse[i]! > 0 && v.sold <= BASE_YEAR).map((v) => r.years[i]! - v.sold);
		expect(Math.max(...oldest(1))).toBe(9);
		expect(r.fossil[9]).toBeGreaterThan(0);
		expect(r.fossil[10]).toBe(0);
		// Clean units sold in 2027 are still in use at 15.
		expect(r.vintages.find((v) => v.sold === BASE_YEAR + 1)!.inUse[16]).toBeGreaterThan(0);
	});

	test('retiring early while sales stay fossil changes no emissions', () => {
		const r = simulate(cars, { clean: null, retireAt: 10 });
		for (const e of r.emissions) expect(relative(e, 2000)).toBeLessThan(1e-12);
	});

	test('with fossil sales, retiring early changes emissions only where one of the stocks is in surplus, and then either way', () => {
		const coal: Equipment = { meanLifetime: 46, spread: 10.4, stock: 2050, intensity: 4.99, growth: 0 };
		const avoided = (growth: number, retireAt: number) => {
			const plain = simulate({ ...coal, growth });
			const early = simulate({ ...coal, growth }, { clean: null, retireAt });
			plain.years.forEach((_, i) => {
				if (!plain.surplus[i] && !early.surplus[i]) expect(relative(early.emissions[i]!, plain.emissions[i]!)).toBeLessThan(1e-11);
			});
			return (cumulative(plain.emissions).at(-1)! - cumulative(early.emissions).at(-1)!) / 1000;
		};
		expect(Math.abs(avoided(0, 30))).toBeLessThan(1e-9);
		expect(Math.abs(avoided(2, 30))).toBeLessThan(1e-9);
		// A younger stock outlasts a falling demand; taking surplus units away saves their emissions.
		expect(avoided(-3, 30)).toBeLessThan(-30);
		expect(avoided(-10, 1)).toBeGreaterThan(150);
	});

	test('a fast decline in demand leaves surplus stock, which is marked', () => {
		const r = simulate({ ...cars, spread: 0, growth: -10 });
		// 1/20 retires in the first year, and a tenth is no longer wanted.
		expect(r.surplus[1]).toBe(true);
		expect(r.fossil[1]).toBeCloseTo(950, 9);
		expect(spans(r.years, r.surplus)).toMatch(/^2027–20\d\d/);
	});
});

describe('the pieces', () => {
	test('each path of clean sales starts at 0 and is exactly 1 from its year on', () => {
		for (const shape of ['step', 'linear', 's-curve'] as Shape[]) {
			const at = (y: number) => cleanShare(y, { by: 2036, shape });
			expect([at(2026), at(2036), at(2100)]).toEqual([0, 1, 1]);
			expect(at(2031)).toBe(shape === 'step' ? 0 : 0.5);
		}
		expect(cleanShare(2100, null)).toBe(0);
	});

	test('groups of vintages hold the whole stock', () => {
		const r = simulate({ ...cars, growth: 1 }, { clean: { by: 2035, shape: 's-curve' }, retireAt: 25 });
		const groups = vintageGroups(r);
		expect(groups.map((g) => g.label)).toEqual(['Sold up to 2006', 'Sold 2007–2016', 'Sold 2017–2026', 'Sold 2027–2036', 'Sold 2037–2046', 'Sold 2047–2056', 'Sold 2057–2100']);
		r.years.forEach((_, i) => expect(groups.reduce((t, g) => t + g.values[i]!, 0)).toBeCloseTo(r.demand[i]!, 8));
	});

	test('groups of vintages, worked by hand for a fixed lifetime of 20 years: 50 sold each year', () => {
		const groups = vintageGroups(simulate({ ...cars, spread: 0 }));
		const at = (year: number) => groups.map((g) => g.values[year - BASE_YEAR]);
		const close = (values: number[]) => values.map((v) => expect.closeTo(v, 8));
		// In use are the units sold in the last 20 years, this one included.
		expect(at(2026)).toEqual(close([0, 500, 500, 0, 0, 0, 0]));
		expect(at(2030)).toEqual(close([0, 300, 500, 200, 0, 0, 0]));
		expect(at(2049)).toEqual(close([0, 0, 0, 350, 500, 150, 0]));
		expect(at(2100)).toEqual(close([0, 0, 0, 0, 0, 0, 1000]));
	});

	test('spans and thresholds', () => {
		expect(spans([1, 2, 3, 4, 5], [true, true, false, false, true])).toBe('1–2, 5');
		expect(spans([1, 2], [false, false])).toBe('');
		expect(staysBelow([1, 2, 3, 4], [9, 1, 9, 1], 5)).toBe(4);
		expect(staysBelow([1, 2], [9, 9], 5)).toBeNull();
	});

	test('impossible settings are refused', () => {
		expect(() => simulate(cars, { clean: { by: BASE_YEAR, shape: 'step' }, retireAt: null })).toThrow(/2027/);
		expect(() => simulate(cars, { clean: null, retireAt: 0 })).toThrow(/age/);
		expect(() => simulate({ ...cars, stock: -1 })).toThrow(/negative/);
	});
});
