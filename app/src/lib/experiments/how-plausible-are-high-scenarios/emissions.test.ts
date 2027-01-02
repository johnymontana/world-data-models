import { expect, test } from 'vitest';
import { parseGlobal } from '../../budget/packs';
import { recordedCo2, scenarioCo2 } from './emissions';

test('compare fossil plus land use from the first independent year, without projections', () => {
	const history = parseGlobal(`year,fossil_gtco2,land_use_gtco2,status
2021,35,4,estimate
2022,36,4.5,estimate
2023,37,-1,estimate
2024,38,4,projection`);
	expect(recordedCo2(history)).toEqual({ x: [2022, 2023], y: [40.5, 36] });
});

test('use calendar years, keeping the last year and net negative emissions', () => {
	const years = Float64Array.from({ length: 81 }, (_, i) => 2021 + i);
	const series = { CO2: years.map((year) => 2070 - year) };
	const { x, y } = scenarioCo2({ years, series });
	expect(x).toHaveLength(79);
	expect([x[0], y[0], x.at(-1), y.at(-1)]).toEqual([2022, 48, 2100, -30]);
});

test('a gap or incomplete year cannot shift the comparison or draw a spurious line', () => {
	const history = parseGlobal(`year,fossil_gtco2,land_use_gtco2,status
2022,36,4,estimate
2024,37,3,estimate`);
	expect(() => recordedCo2(history)).toThrow('one CO₂ total');
	expect(() => recordedCo2([{ ...history[0]!, total: NaN }])).toThrow('one CO₂ total');
	expect(() => scenarioCo2({ years: Float64Array.of(2022, 2023), series: { CO2: Float64Array.of(42, 43) } })).toThrow('Missing');
});
