import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const css = readFileSync('src/lib/styles/app.css', 'utf8');
const colours = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
const [lightBlock, darkBlock] = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => m[1]!);
const themes = { light: colours(lightBlock!), dark: colours(darkBlock!) };

/** WCAG 2.2 contrast ratio. */
function contrast(a: string, b: string): number {
	const luminance = (hex: string) => {
		const [r, g, blue] = [1, 3, 5].map((at) => {
			const c = parseInt(hex.slice(at, at + 2), 16) / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r! + 0.7152 * g! + 0.0722 * blue!;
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
