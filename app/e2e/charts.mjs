// The shared charts, drawn in the browser with made-up numbers: what the eye
// sees, the table, the description and the pointer's readout must agree.
// No page uses every mode, so the components are bundled here and mounted on
// a page of the app, which brings the stylesheet.

import { join } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build } from 'vite';

async function bundle(appDir) {
	const [result] = await build({
		configFile: false,
		root: appDir,
		logLevel: 'error',
		publicDir: false,
		plugins: [svelte({ configFile: false, compilerOptions: { css: 'injected' } })],
		define: { 'process.env.NODE_ENV': '"production"' },
		build: { write: false, lib: { entry: join(appDir, 'e2e', 'fixtures', 'charts.js'), formats: ['iife'], name: 'charts' } }
	});
	return result.output.find((o) => o.type === 'chunk' && o.isEntry).code;
}

export default async ({ appDir, check, expect, open }) => {
	const code = await bundle(appDir);
	const page = await open();
	await page.getByRole('heading', { level: 1 }).waitFor();
	await page.addScriptTag({ content: code });
	const show = async (name, props) => {
		await page.evaluate(([n, p]) => globalThis.__mountChart(n, p), [name, props]);
		await page.getByRole('img').waitFor();
	};
	const table = async () => {
		await page.locator('summary').click();
		await page.getByRole('table').waitFor();
		return page.getByRole('row').evaluateAll((rows) => rows.map((r) => [...r.cells].map((c) => c.textContent)));
	};
	const same = (got, want) => expect(JSON.stringify(got) === JSON.stringify(want), `${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

	const values = [400, 450, 500];
	for (const [name, data] of [
		['SeriesChart', { series: [{ label: 'Observed', values }] }],
		['PlumeChart', { median: values }]
	]) {
		await check(`charts-zero-${name}`, `${name} includes zero by default and fits the data when zero is false`, async () => {
			const props = { title: 'Concentration', unit: 'ppm', x: [2000, 2001, 2002], ...data };
			const axis = async (options) => {
				await show(name, options);
				return page.getByRole('img').evaluate((svg) => ({
					domain: svg.scale('y').domain,
					// The pointer can add a vertical rule.
					horizontal: [...svg.querySelectorAll('[aria-label=rule] line')].some((line) => line.getBBox().width > 0)
				}));
			};
			same(await axis(props), { domain: [0, 500], horizontal: true });
			same(await axis({ ...props, zero: false }), { domain: [400, 500], horizontal: false });
		});
	}

	await check('charts-category-order', 'stacked bars are drawn in the order given, as in the table', async () => {
		const x = ['near-term', 'mid-term', 'long-term'];
		await show('SeriesChart', { title: 'Bars', unit: 'W', mode: 'stacked-bar', xLabel: 'Period', x, series: [{ label: 'a', values: [1, 2, 3] }, { label: 'b', values: [-1, -1, -1] }] });
		const drawn = await page.getByRole('img').evaluate((svg, names) =>
			[...svg.querySelectorAll('text')]
				.filter((t) => names.includes(t.textContent))
				.sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
				.map((t) => t.textContent), x);
		same(drawn, x);
		// The bars themselves, by height: part a grows from left to right.
		const heights = await page.getByRole('img').evaluate((svg) =>
			[...svg.querySelectorAll('[aria-label=bar] rect')]
				.map((r) => r.getBoundingClientRect())
				.sort((a, b) => a.x - b.x || b.height - a.height)
				.map((r) => r.height));
		expect(heights.length === 6, `${heights.length} bars`);
		const [first, , second, , third] = heights;
		expect(first < second && second < third, `heights ${heights}`);
		same((await table()).slice(1).map((r) => r[0]), x);
		return drawn.join(', ');
	});

	await check('charts-sign-change', 'in a stacked area, a part that changes sign is drawn on both sides of zero and never joined across it', async () => {
		await show('SeriesChart', { title: 'Areas', unit: 'W', mode: 'stacked-area', x: [1, 2, 3, 4], series: [{ label: 'a', values: [2, 2, 2, 2] }, { label: 'b', values: [1, -1, 1, -1] }] });
		const { zero, areas } = await page.getByRole('img').evaluate((svg) => {
			const box = (e) => e.getBoundingClientRect();
			return {
				zero: box(svg.querySelector('[aria-label=rule] line')).y,
				areas: [...svg.querySelectorAll('[aria-label=area] path')].map((p) => [box(p).top, box(p).bottom]).filter(([top, bottom]) => bottom - top > 1)
			};
		});
		// a above zero, b above and b below. Pixels; the outline is 1 wide.
		expect(areas.length === 3, `${areas.length} areas: ${JSON.stringify(areas)}`);
		for (const [top, bottom] of areas) expect(bottom <= zero + 1 || top >= zero - 1, `an area from ${top} to ${bottom} crosses zero at ${zero}`);
	});

	await check('charts-plume-references', 'a plume’s reference series is in its table, its description and the readout under the pointer', async () => {
		await show('PlumeChart', {
			title: 'Plume',
			unit: '°C',
			x: [2000, 2001, 2002],
			median: [1, 2, 3],
			bands: [{ label: '5–95%', low: [0, 1, 2], high: [2, 3, 4] }],
			series: [{ label: 'Observed', x: [1999, 2000, 2001], y: [0.25, 1.25, 1.75] }]
		});
		same(await table(), [
			['Year', 'Median', '5–95%', 'Observed'],
			['1999', '–', '–', '0.25'],
			['2000', '1.00', '0.00 to 2.00', '1.25'],
			['2001', '2.00', '1.00 to 3.00', '1.75'],
			['2002', '3.00', '2.00 to 4.00', '–']
		]);
		const chart = page.getByRole('img');
		const label = await chart.getAttribute('aria-label');
		expect(label.includes('Observed: 0.25 °C in 1999 to 1.75 °C in 2001'), label);
		const readout = async (fraction) => {
			const box = await chart.boundingBox();
			await page.mouse.move(box.x + 48 + (box.width - 48 - 20) * fraction, box.y + box.height / 2);
			const tip = chart.locator('[aria-label=tip] text');
			await tip.waitFor();
			return (await tip.locator('tspan').allTextContents()).map((t) => t.replace('\u200b', '').trim()).filter(Boolean);
		};
		same(await readout(2 / 3), ['2001', 'Median: 2.00', '5–95%: 1.00 to 3.00', 'Observed: 1.75']);
		same(await readout(0), ['1999', 'Observed: 0.25']);
	});

	await check('charts-plume-bands', 'a plume draws two bands, and refuses a third instead of leaving it out', async () => {
		const bands = ['5–95%', '17–83%', '33–67%'].map((label, i) => ({ label, low: [0, 1, 2].map((v) => v + i / 4), high: [2, 3, 4].map((v) => v - i / 4) }));
		const props = { title: 'Bands', unit: '°C', x: [2000, 2001, 2002], median: [1, 2, 3] };
		await show('PlumeChart', { ...props, bands: bands.slice(0, 2) });
		const areas = await page.getByRole('img').locator('[aria-label=area] path').count();
		expect(areas === 2, `${areas} areas`);
		same((await table())[1], ['2000', '1.00', '0.00 to 2.00', '0.25 to 1.75']);
		const message = await show('PlumeChart', { ...props, bands }).then(() => 'drawn', (err) => err.message);
		expect(message.includes('at most 2 bands, not 3: 5–95%, 17–83%, 33–67%'), message);
	});
};
