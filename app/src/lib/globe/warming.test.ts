import { expect, test } from 'vitest';
import { packFacts } from '../lineage/pack-facts';
import { PRECIPITATION_RAMP, rampColour, rampPosition, SPREAD_RAMP, WARMING_RAMP } from './ramp';
import { csv, latitude, longitude, scale, scenarioCredits, signed, size, spreadAt, step } from './warming';

test('the spread is taken over local warming, so it also holds when the globe cools', () => {
	expect(spreadAt([1, 3], 2)).toEqual({ sd: 2, min: 2, max: 6 });
	expect(spreadAt([1, 3], -2)).toEqual({ sd: 2, min: -6, max: -2 });
});

test('precipitation never falls by more than all of it, while the spread stays that of the unlimited values', () => {
	expect([scale(-30, 2, -100), scale(-30, 4, -100), scale(-30, 4)]).toEqual([-60, -100, -120]);
	expect(spreadAt([-30, 10], 4, -100)).toEqual({ sd: 80, min: -100, max: 40 });
});

test('numbers are written with a sign and without floating-point noise', () => {
	expect([1.5, -0.204, -0.001, NaN].map((v) => signed(v))).toEqual(['+1.50', '−0.20', '0.00', '–']);
	expect([0.349, NaN].map((v) => size(v))).toEqual(['0.35', '–']);
	expect([61.25 - 60, -(0.1 + 0.2), 1.2500000000000142].map(step)).toEqual(['1.25', '0.3', '1.25']);
	expect([latitude(-12.345), longitude(359), longitude(-181)]).toEqual(['12.35° S', '1.00° W', '179.00° E']);
});

test('CSV cells with commas or quotes are quoted', () => {
	expect(csv(['a', 'b'], [['x, "y"', 1.5]])).toBe('a,b\r\n"x, ""y""",1.5\r\n');
});

test('run downloads keep each input’s terms and citation even for an unfamiliar licence', () => {
	const files = [
		{ path: 'a', source: { url: 'https://example.org/a' }, attribution: 'A', licence: { spdx: 'CC-BY-SA-4.0' }, licence_status: 'unresolved' },
		{ path: 'b', source: { url: 'https://example.org/b' }, attribution: 'B', licence: 'Something new' }
	];
	const pack = packFacts({ files }, { sha256: 'hash', url: 'https://example.org/manifest.json' });
	expect(scenarioCredits(pack)).toEqual([
		'hash', 'a: https://example.org/a | b: https://example.org/b',
		'a: CC BY-SA 4.0 · share-alike, some inputs have no named licence | b: Something new · not recognised, check its terms',
		'a: A | b: B'
	]);
	expect(scenarioCredits(null)).toEqual(['', '', '', '']);
});

test('a ramp position is where the ramp has that value', () => {
	expect([-10, -5, 0, 5, 10, 99].map((v) => rampPosition(WARMING_RAMP, v))).toEqual([0, 25, 50, 75, 100, 100]);
	expect(rampPosition(SPREAD_RAMP, 1.5)).toBe(50);
	expect(rampColour(WARMING_RAMP.stops, 0.5)).toEqual([0xf7, 0xf7, 0xf7]);
	expect(rampColour(PRECIPITATION_RAMP.stops, rampPosition(PRECIPITATION_RAMP, 0) / 100)).toEqual([0xf5, 0xf5, 0xf5]);
});
