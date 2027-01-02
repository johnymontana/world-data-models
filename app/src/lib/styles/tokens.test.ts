import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { seriesColour } from '../charts/palette';
import * as ramps from '../globe/ramp';

const css = readFileSync('src/lib/styles/app.css', 'utf8');
const colours = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
const [lightBlock, darkBlock] = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => m[1]!);
const themes = { light: colours(lightBlock!), dark: colours(darkBlock!) };

function linearRgb(hex: string): ramps.Rgb {
	return [1, 3, 5].map((at) => {
		const c = parseInt(hex.slice(at, at + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as ramps.Rgb;
}

/** WCAG 2.2 contrast ratio. */
function contrast(a: string, b: string): number {
	const luminance = (hex: string) => {
		const [r, g, blue] = linearRgb(hex);
		return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
	};
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (high! + 0.05) / (low! + 0.05);
}

test('both themes define the same colours', () => {
	expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
});

test.each(['light', 'dark'] as const)('%s: text meets 4.5:1 and controls 3:1 on both surfaces', (theme) => {
	const t = themes[theme];
	for (const surface of [t.surface!, t['surface-raised']!]) {
		for (const name of ['text', 'text-muted', 'accent', 'good', 'warning', 'critical', 'series-reference']) {
			expect(contrast(t[name]!, surface), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
		}
		expect(contrast(t['border-control']!, surface), `border-control on ${surface}`).toBeGreaterThanOrEqual(3);
	}
	expect(contrast(t['accent-text']!, t.accent!)).toBeGreaterThanOrEqual(4.5);
});

test('series colours meet 3:1, except four light ones that need a label or a table beside them', () => {
	const weak = (theme: 'light' | 'dark') =>
		[1, 2, 3, 4, 5, 6, 7, 8].filter((n) => contrast(themes[theme][`series-${n}`]!, themes[theme].surface!) < 3);
	expect(weak('dark')).toEqual([]);
	// The chart components always carry a legend and a data table.
	expect(weak('light')).toEqual([2, 3, 4, 5]);
});

// #157. Simulate complete protanopia and deuteranopia with the severity 1.0
// matrices of Machado et al. 2009 (doi:10.1109/TVCG.2009.113). That paper
// covers tritanomaly only and says it does not model tritanopia, so use Brettel
// et al. 1997 (doi:10.1364/JOSAA.14.002647) for it, with the matrices of
// libDaltonLens (public domain, https://github.com/DaltonLens/libDaltonLens).
// Both work in linear sRGB. Clip to the display gamut.
// Compare Euclidean distances in Oklab. CSS Color 4 uses 0.02 ΔEOK as a
// just noticeable difference, for gamut mapping
// (https://www.w3.org/TR/css-color-4/#pseudo-binsearch).
// Our guard bands are two such differences for adjacent specified ramp stops
// and five for adjacent series 1–2 through 7–8 in both themes, since thin
// lines need more separation. No wraparound. The continuous gradient between
// stops has no discrete steps. These are project regression thresholds.
const minRampDistance = 0.04;
const minSeriesDistance = 0.10;

const simulations = {
	protanopia: [
		[0.152286, 1.052583, -0.204868],
		[0.114503, 0.786281, 0.099216],
		[-0.003882, -0.048116, 1.051998]
	],
	deuteranopia: [
		[0.367322, 0.860646, -0.227968],
		[0.280085, 0.672501, 0.047413],
		[-0.011820, 0.042940, 0.968881]
	]
} as const;
// Two half planes, each with its own projection, on either side of a plane through the greys.
const tritan = {
	plane: [0.03901, -0.02788, -0.01113],
	above: [
		[1.01277, 0.13548, -0.14826],
		[-0.01243, 0.86812, 0.14431],
		[0.07589, 0.80500, 0.11911]
	],
	below: [
		[0.93678, 0.18979, -0.12657],
		[0.06154, 0.81526, 0.12320],
		[-0.37562, 1.12767, 0.24796]
	]
} as const;
const modes = ['protanopia', 'deuteranopia', 'tritanopia'] as const;

function simulate([r, g, b]: ramps.Rgb, mode: (typeof modes)[number]): ramps.Rgb {
	const [x, y, z] = tritan.plane;
	const matrix = mode !== 'tritanopia' ? simulations[mode] : x * r + y * g + z * b >= 0 ? tritan.above : tritan.below;
	return matrix.map(([x, y, z]) => Math.max(0, Math.min(1, x * r + y * g + z * b))) as ramps.Rgb;
}

// D65 linear sRGB to Oklab, 2021 matrices at https://bottosson.github.io/posts/oklab/
function oklab([r, g, b]: ramps.Rgb): [number, number, number] {
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
	];
}

test('colour conversion uses linear light, clips simulated primaries and preserves neutral grey', () => {
	const red = linearRgb('#ff0000');
	expect(simulate(red, 'protanopia')).toEqual([0.152286, 0.114503, 0]);
	expect(simulate(red, 'deuteranopia')).toEqual([0.367322, 0.280085, 0]);
	expect(simulate(red, 'tritanopia')).toEqual([1, 0, 0.07589]);
	expect(simulate(linearRgb('#00ff00'), 'tritanopia')).toEqual([0.18979, 0.81526, 1]);
	expect(oklab(red).map((v) => v.toFixed(6))).toEqual(['0.627955', '0.224863', '0.125846']);
	const [l, a, b] = oklab(linearRgb('#808080'));
	expect(l).toBeCloseTo(0.599871, 6);
	expect(Math.hypot(a, b)).toBeLessThan(1e-6);
});

test.each(modes)('%s separates neighbouring chart series and ramp stops', (mode) => {
	function compare(name: string, stops: readonly string[], minimum: number) {
		expect(stops.length).toBeGreaterThan(1);
		const values = stops.map((hex) => oklab(simulate(linearRgb(hex), mode)));
		for (let i = 1; i < values.length; i++) {
			const distance = Math.hypot(...values[i]!.map((v, j) => v - values[i - 1]![j]!));
			expect.soft(distance, `${name} ${i}–${i + 1} (${stops[i - 1]}, ${stops[i]})`).toBeGreaterThanOrEqual(minimum);
		}
	}
	for (const [name, theme] of Object.entries(themes)) {
		const series = Array.from({ length: 8 }, (_, i) => {
			const token = seriesColour(i + 1).match(/^var\(--([\w-]+)\)$/)![1]!;
			return theme[token]!;
		});
		compare(name, series, minSeriesDistance);
	}
	const maps = Object.entries(ramps).flatMap(([name, value]) =>
		typeof value === 'object' && value && 'stops' in value ? [{ name, stops: value.stops }] : []
	);
	expect(maps.length).toBeGreaterThanOrEqual(4);
	for (const { name, stops } of maps) compare(name, stops, minRampDistance);
});
