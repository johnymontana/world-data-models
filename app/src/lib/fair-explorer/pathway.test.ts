import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { FairEngine } from '../models/fair/engine';
import {
	applyPathway,
	carbonFacts,
	CO2_LIMITS,
	DECADES,
	describePathway,
	emissionsFromTable,
	interpolateChange,
	isEdited,
	MOST_REMOVED,
	pathwayProblem,
	preset,
	setDecade,
	SPECIES,
	toEdits,
	totalCo2,
	valueIn,
	type Emissions,
	type Pathway
} from './pathway';
import { loadEngine, staticFetch } from './testing';

/** A made-up scenario: fossil 40 until 2100, then to zero in 2200; land use 4 falling to −2 in 2100. */
function made(): Emissions {
	const years = Array.from({ length: 550 }, (_, i) => 1750 + i);
	const series = (f: (year: number) => number) => Float64Array.from(years, f);
	return {
		years,
		series: {
			fossil: series((y) => (y <= 2100 ? 40 : Math.max(0, (40 * (2200 - y)) / 100))),
			landUse: series((y) => (y <= 2000 ? 4 : y <= 2100 ? 4 - (6 * (y - 2000)) / 100 : y <= 2150 ? (-2 * (2150 - y)) / 50 : 0)),
			ch4: series(() => 300),
			n2o: series(() => 12),
			sulfur: series(() => 80)
		}
	};
}

test('a preset changes nothing and needs no edits', () => {
	const base = made();
	const out = applyPathway(base, preset('x'));
	expect(out.series).toEqual(base.series);
	expect(toEdits(base, out)).toEqual([]);
	expect(isEdited(preset('x'))).toBe(false);
});

test('a decade edit takes the value asked for, fades to its neighbours, and leaves history alone', () => {
	const base = made();
	const p = setDecade(base, preset('x'), 'fossil', 2050, 10);
	const out = applyPathway(base, p);
	expect(valueIn(out, 'fossil', 2050)).toBeCloseTo(10, 12);
	expect(valueIn(out, 'fossil', 2045)).toBeCloseTo(25, 12);
	for (const year of [1900, 2026, 2030, 2040, 2060, 2100, 2150]) expect(valueIn(out, 'fossil', year)).toBe(valueIn(base, 'fossil', year));
	expect(toEdits(base, out).map((e) => [e.species, e.from])).toEqual([['CO2 FFI', 2027]]);
	// Setting the scenario's own value again removes the edit.
	expect(isEdited(setDecade(base, p, 'fossil', 2050, 40))).toBe(false);
});

test('the first decade is reached in a straight line from 2026', () => {
	expect(interpolateChange({ 2030: 8 }, 2026)).toBe(0);
	expect(interpolateChange({ 2030: 8 }, 2027)).toBe(2);
	expect(interpolateChange({ 2030: 8 }, 2035)).toBe(4);
	expect(interpolateChange({ 2100: 8 }, 2200)).toBe(8);
});

test('after 2100 a change shrinks with the scenario’s own emissions', () => {
	const base = made();
	const zero = applyPathway(base, setDecade(base, preset('x'), 'fossil', 2100, 0));
	for (const year of [2100, 2101, 2150, 2200, 2299]) expect(valueIn(zero, 'fossil', year)).toBeCloseTo(0, 12);
	const half = applyPathway(base, setDecade(base, preset('x'), 'fossil', 2100, 20));
	expect(valueIn(half, 'fossil', 2150)).toBeCloseTo(10, 12);
});

test('peak and net zero: total CO2 follows the scenario, then a straight line, then stays at zero', () => {
	const base = made();
	const p = { ...preset('x'), shape: { peak: 2035, netZero: 2055 } };
	const out = applyPathway(base, p);
	const total = totalCo2(out);
	const before = totalCo2(base);
	const at = (year: number) => total[year - 1750]!;
	expect(at(2035)).toBe(before[285]);
	expect(at(2045)).toBeCloseTo(before[285]! / 2, 12);
	for (const year of [2055, 2080, 2100, 2150, 2299]) expect(at(year)).toBeCloseTo(0, 12);
	expect(out.series.landUse).toBe(base.series.landUse);
	expect(carbonFacts(out).netZeroYear).toBe(2055);
	// It holds when land use is edited as well.
	const both = applyPathway(base, setDecade(base, p, 'landUse', 2060, -5));
	expect(totalCo2(both)[2060 - 1750]).toBeCloseTo(0, 12);
	expect(() => applyPathway(base, { ...p, shape: { peak: 2060, netZero: 2050 } })).toThrow(/later net-zero year/);
});

test('factors are phased in by 2050 and held', () => {
	const base = made();
	const out = applyPathway(base, { ...preset('x'), ch4: 0.5, sulfur: 2 });
	expect([2026, 2038, 2050, 2299].map((y) => valueIn(out, 'ch4', y))).toEqual([300, 225, 150, 150]);
	expect(valueIn(out, 'sulfur', 2060)).toBe(160);
	expect(toEdits(base, out).map((e) => e.species)).toEqual(['CH4', 'Sulfur']);
	expect(toEdits(base, out)[0]).toMatchObject({ kind: 'replace', from: 2027 });
});

test('facts: peak, net zero and the sum from 2027 to 2100', () => {
	const base = made();
	const facts = carbonFacts(base);
	expect(facts.peakYear).toBe(2022);
	expect(facts.netZeroYear).toBeNull();
	// 74 years of 40, plus land use averaging 4 − 0.06·(y − 2000).
	expect(facts.cumulative).toBeCloseTo(74 * 40 + 74 * 4 - 0.06 * ((27 + 100) / 2) * 74, 8);
});

test('labels say what was edited', () => {
	expect(describePathway({ ...preset('x'), shape: { peak: 2030, netZero: 2060 }, ch4: 0.5 }, 'SSP2-4.5')).toBe('SSP2-4.5, CO₂ falling from 2030 to net zero in 2060, CH₄ ×0.5');
});

test('a peak year in which total CO2 is already at or below zero is refused, not ignored', () => {
	const base = made();
	const removing = setDecade(base, setDecade(base, preset('x'), 'fossil', 2070, -5), 'fossil', 2080, -5);
	const low: Emissions = applyPathway(base, removing);
	const p = { ...preset('x'), shape: { peak: 2070, netZero: 2090 } };
	expect(pathwayProblem(low, p)).toMatch(/already at or below zero in 2070/);
	expect(() => applyPathway(low, p)).toThrow(/already at or below zero/);
	expect(pathwayProblem(base, p)).toBeNull();
	// An edit of land use can make it possible, and can then be taken back.
	const helped = setDecade(low, p, 'landUse', 2070, 12);
	expect(pathwayProblem(low, helped)).toBeNull();
	expect(pathwayProblem(low, setDecade(low, helped, 'landUse', 2070, valueIn(low, 'landUse', 2070)))).toMatch(/already at or below zero/);
});

test('decade values outside the limits are refused; those at the limits are not', () => {
	const base = made();
	for (const [sector, { min, max }] of Object.entries(CO2_LIMITS) as ['fossil' | 'landUse', { min: number; max: number }][]) {
		for (const value of [min, max]) expect(pathwayProblem(base, setDecade(base, preset('x'), sector, 2050, value))).toBeNull();
		for (const value of [min - 1, max + 1, -1000]) expect(pathwayProblem(base, setDecade(base, preset('x'), sector, 2050, value))).toMatch(/in 2050 must be from/);
	}
	expect(pathwayProblem(base, { ...preset('x'), fossil: { 2050: NaN } })).not.toBeNull();
});

/** These use the model and its scenarios, which takes seconds on a busy machine. */
const SLOW = 180_000;
let engine: FairEngine;
beforeAll(async () => {
	vi.stubGlobal('fetch', staticFetch);
	engine = await loadEngine();
}, SLOW);
afterAll(() => vi.unstubAllGlobals());
const read = async (scenario: string) => emissionsFromTable(await engine.emissions({ scenario, species: Object.values(SPECIES) }));
/** The lowest balance of CO2 from 2027 to any later year, Gt. */
function lowest(e: Emissions): number {
	let [sum, low] = [0, 0];
	totalCo2(e).subarray(2027 - 1750).forEach((v) => (low = Math.min(low, (sum += v))));
	return low;
}

test('every scenario of the pack is within the limits', async () => {
	for (const { id } of engine.info().scenarios) {
		const base = await read(id);
		for (const sector of ['fossil', 'landUse'] as const) {
			const later = base.series[sector].subarray(2027 - 1750);
			expect(Math.min(...later)).toBeGreaterThan(CO2_LIMITS[sector].min);
			expect(Math.max(...later)).toBeLessThan(CO2_LIMITS[sector].max);
		}
		expect(lowest(base)).toBeGreaterThan(-MOST_REMOVED);
	}
}, SLOW);

/** The same fossil value in every decade from `first`, over a scenario. */
const from = (base: Emissions, scenario: string, first: number, value: number) => DECADES.filter((d) => d >= first).reduce<Pathway>((p, d) => setDecade(base, p, 'fossil', d, value), preset(scenario));

// A test each, because each runs the whole ensemble: 0.5 s on an idle machine of 4 cores, 9 to 39 s at a load average of 27 to 55.
test.each([
	['ssp119', 2030],
	['ssp119', 2060],
	['ssp245', 2030],
	['ssp245', 2060]
])('the strongest removal allowed in %s from %i leaves every member more CO2 than in 1850', async (scenario, first) => {
	const base = await read(scenario);
	let [allowed, refused] = [0, CO2_LIMITS.fossil.min - 1];
	for (let i = 0; i < 12; i += 1) {
		const middle = (allowed + refused) / 2;
		if (pathwayProblem(base, from(base, scenario, first, middle))) refused = middle;
		else allowed = middle;
	}
	const edited = applyPathway(base, from(base, scenario, first, allowed));
	const run = await engine.run({ scenario, edits: toEdits(base, edited), outputs: ['concentration:CO2'], memberSeries: ['concentration:CO2'] });
	const co2 = run.series['concentration:CO2']!.members!;
	const steps = run.years.length;
	for (let m = 0; m < run.inputs.members.count; m += 1) {
		const own = co2.subarray(m * steps, (m + 1) * steps);
		if (!(Math.min(...own.subarray(2027 - 1750)) > own[1850 - 1750]!)) throw new Error(`${scenario}, ${allowed} Gt from ${first}: member ${m} falls below its value in 1850`);
	}
}, SLOW);

test.each(['ssp119', 'ssp245'])('in %s the removal that gave negative concentrations is refused', async (scenario) => {
	const base = await read(scenario);
	expect(pathwayProblem(base, from(base, scenario, 2050, -1000))).not.toBeNull();
	expect(pathwayProblem(base, from(base, scenario, 2030, -25))).toMatch(/more than 1000 Gt/);
}, SLOW);
