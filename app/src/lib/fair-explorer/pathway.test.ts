import { expect, test } from 'vitest';
import { applyPathway, carbonFacts, describePathway, interpolateChange, isEdited, preset, setDecade, toEdits, totalCo2, valueIn, type Emissions } from './pathway';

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
	expect(() => applyPathway(base, { ...p, shape: { peak: 2060, netZero: 2050 } })).toThrow(/not possible/);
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
	expect(describePathway({ ...preset('x'), shape: { peak: 2030, netZero: 2060 }, ch4: 0.5 }, 'SSP2-4.5')).toBe('SSP2-4.5, peak 2030, net zero 2060, CH₄ ×0.5');
});
