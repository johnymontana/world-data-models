import { execFileSync } from 'node:child_process';
import { rejects } from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ready } from './sizes.mjs';
import { checkKeys } from './lib/access-keys.mjs';
import { checkCharts } from './lib/access-charts.mjs';
import { figures, prepare, views } from './lib/access-views.mjs';
import { coastReference } from './lib/coast.mjs';
import { SERVICE } from './degree-days.mjs';
import { readPack } from './warming-map.mjs';

// Degree days asks a live service. Every request is answered here.
export const liveOrigins = [SERVICE];

// NODE_PATH and the global npm prefix need not agree in an npm script.
function axeScript() {
	try {
		return createRequire(import.meta.url).resolve('axe-core/axe.min.js');
	} catch {
		return join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'axe-core', 'axe.min.js');
	}
}
const axePath = axeScript();

async function wcag(page) {
	if (await page.evaluate(() => !globalThis.axe)) await page.addScriptTag({ path: axePath });
	const { violations, incomplete } = await page.evaluate(async () => {
		if (axe.version !== '4.14.1') throw new Error('Install axe-core@4.14.1 globally');
		const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
		const { violations, incomplete } = await axe.run(document, { runOnly: { type: 'tag', values: tags } });
		const list = (all) => all.map((v) => [v.id, v.nodes.length, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])]);
		return { violations: list(violations), incomplete: list(incomplete) };
	});
	if (violations.length) throw new Error(JSON.stringify(violations));
	// What axe-core could not decide, such as text over a gradient, is for a person to look at.
	return incomplete.map(([id, nodes, some]) => `undecided: ${id} on ${nodes}, e.g. ${some[0][0]}`).join('; ');
}

// Run once before interaction. Watch CSS, media, the controls and the
// globe camera. Loading the initial static data is allowed.
function watchMotion() {
	const starts = [];
	for (const type of ['animationstart', 'transitionrun', 'play'])
		document.addEventListener(type, (e) => starts.push(type + ' on ' + e.target.localName), true);
	globalThis.motionStarts = starts;
}

async function noMotion(page) {
	await page.evaluate(async () => {
		if (!matchMedia('(prefers-reduced-motion: reduce)').matches) throw new Error('Missing reduced motion setting');
		const state = () => {
			const map = globalThis.__wdm?.globe?.view?.map;
			const values = [...document.querySelectorAll('input[type=range], [role=slider]')].map((el) => el.value ?? el.getAttribute('aria-valuenow'));
			return JSON.stringify([map?.getCenter(), map?.getZoom(), map?.getBearing(), values]);
		};
		const initial = state();
		for (let i = 0; i < 12; i++) {
			await new Promise((resolve) => requestAnimationFrame(resolve));
			if (state() !== initial || document.getAnimations().some((a) => a.playState === 'running'))
				throw new Error('Movement before user interaction');
		}
		if (globalThis.motionStarts.length) throw new Error(globalThis.motionStarts.join(', '));
	});
}

async function keyboardMap(page, disk, expect) {
	await page.getByTestId('globe-status').filter({ hasText: 'Field ready.' }).waitFor();
	await page.getByTestId('region-table').getByRole('row').nth(1).waitFor({ state: 'attached' });
	await page.getByTestId('mode-level').press('Space');
	const level = Number(await page.getByTestId('delta').inputValue());
	const lat = page.getByTestId('lat');
	await lat.press('ControlOrMeta+a');
	await page.keyboard.type('40');
	await page.keyboard.press('Tab');
	expect(await page.getByTestId('lon').evaluate((el) => document.activeElement === el), 'longitude did not follow latitude');
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('15');
	await page.keyboard.press('Enter');
	const said = await page.getByTestId('announcement').filter({ hasText: 'Mediterranean' }).textContent();
	// Annual temperature pattern on the pack's 288 × 180 grid, 0–360° longitude.
	const expected = disk.mean[(40 + 90) * 288 + Math.floor(15 / 1.25)] * level;
	const text = await page.getByTestId('probe-local').textContent();
	expect(level > 0 && Math.abs(Number(text.replace('−', '-')) - expected) <= 5.01e-3 &&
		said.includes(text) && said.includes('local warming'), `${said}, expected ${expected}`);
	return said;
}

// The map of Charleston has the hospital table and the flooded area as its text.
// Type a rise, and compare both with a flood and routes worked out in Node.
async function keyboardCoast(page, reference, expect) {
	const { start, hospitals, cases: [flood] } = reference;
	expect(await page.getByTestId('coast-map').evaluate((map) => /hospital table/.test(map.closest('[role=img]')?.getAttribute('aria-label'))), 'The map does not name its table');
	const rise = page.getByLabel('Exact rise (mm)');
	await rise.press('ControlOrMeta+a');
	await page.keyboard.type(String(flood.riseMm));
	await page.keyboard.press('Tab');
	const table = page.locator(`[data-testid=access-table][data-rise="${flood.riseMm}"]`);
	await table.waitFor({ timeout: 120_000 });
	expect(await page.evaluate(() => globalThis.__wdm.coast.snapshot().start) === start.key, 'Another start than the reference');
	const area = await page.getByTestId('flood-area').innerText();
	expect(flood.areaM2 > 0 && Number(area.replaceAll(',', '')) === Number((flood.areaM2 / 1e6).toFixed(3)), `${area} km², expected ${flood.areaM2} m²`);
	const shown = await table.getByTestId('inbound').allInnerTexts();
	const expected = flood.inbound.map((d) => (d === null ? 'Unreachable' : Math.round(d) + ' m'));
	expect(hospitals.length > 0 && JSON.stringify(shown.map((s) => s.replaceAll(',', ''))) === JSON.stringify(expected), `${shown}, expected ${expected}`);
	return `${area} km², ${shown.join(', ')}`;
}

/** No sideways scroll at 320 CSS pixels. Leaves the viewport as it was. */
async function narrow(page, expect) {
	const before = page.viewportSize();
	await page.setViewportSize({ width: 320, height: 700 });
	const report = await page.evaluate(async () => {
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const width = document.documentElement.scrollWidth;
		const overflow = Array.from(document.querySelectorAll('body *'))
			.filter((el) => !el.closest('.scroll') && el.getBoundingClientRect().right > 320.5)
			.map((el) => [el.localName, el.id, el.getAttribute('class'), Math.ceil(el.getBoundingClientRect().right)])
			.slice(0, 12);
		return { width, overflow };
	});
	expect(report.width <= 320, JSON.stringify(report));
	await page.setViewportSize(before);
}

export default async ({ appDir, base, check, expect, newContext, open, url }) => {
	const start = await open();
	const links = start.getByRole('navigation', { name: 'Pages' }).getByRole('link');
	await links.first().waitFor();
	const hrefs = await links.evaluateAll((all) => all.map((a) => a.href));
	await start.close();
	expect(hrefs.includes(url), 'Missing home link');
	const experiments = await open('experiments');
	const questions = experiments.getByTestId('experiments').getByRole('link');
	await questions.first().waitFor();
	hrefs.push(...await questions.evaluateAll((all) => all.map((a) => a.href)));
	await experiments.close();
	expect(hrefs.every((h) => h.startsWith(url)), 'Unexpected destination in the navigation');
	const pack = readPack(appDir);
	const coast = await coastReference(appDir, [986]);
	for (const colorScheme of ['light', 'dark']) for (const href of hrefs) {
		const path = new URL(href).pathname.slice(base.length);
		const name = path + ' ' + colorScheme;
		const context = await newContext({ colorScheme, reducedMotion: 'reduce' });
		try {
			await context.addInitScript(watchMotion);
			await prepare(context, path);
			const page = await open(href, { context });
			await ready(page, path);
			if (path.startsWith('/experiments/')) {
				await page.locator('[data-testid=evidence][data-state=ready]').waitFor({ timeout: 90_000 });
				await page.locator('figure').first().waitFor({ timeout: 120_000 });
				await page.getByTestId('pack-sources').getByRole('listitem').first().waitFor();
			}
			await check('access-motion', name, () => noMotion(page));
			const audit = async (name, minimum) => {
				await check('access-wcag', name, () => wcag(page));
				await check('access-focus', name, async () => String(await checkKeys(page)));
				await check('access-charts', name, async () => `${await checkCharts(page, minimum)} charts checked`);
			};
			await audit(name, figures[path] ?? 1);
			if (path === '/globe') await check('access-map', name, () => keyboardMap(page, pack, expect));
			else if (path === '/coast') await check('access-map', name, () => keyboardCoast(page, coast, expect));
			else await check('access-map-coverage', name, async () => {
				expect(await page.locator('main canvas').count() === 0, 'Add a keyboard and value check for this canvas');
			});
			await check('access-width', name, () => narrow(page, expect));
			for (const view of views[path] ?? []) {
				const state = `${name}, ${view.name}`;
				await check('access-view', state, () => view.open(page));
				await audit(state, view.figures);
				await check('access-width', state, () => narrow(page, expect));
			}
			// At the end of an isolated visit, break the live DOM once in
			// each of three ways. Require the intended failure, not a timeout.
			if (colorScheme === 'light' && path === '/') await check('access-trap', 'detect a stuck link', async () => {
				await page.getByRole('navigation', { name: 'Pages' }).getByRole('link').first().evaluate((link) => {
					link.addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); });
				});
				await rejects(checkKeys(page), /Tab could not leave <a>/);
			});
			if (colorScheme === 'light' && path === '/globe') await check('access-label', 'detect an unnamed warming slider', async () => {
				await page.locator('label[for=level]').evaluate((label) => label.remove());
				await rejects(wcag(page), /"label",\d+,.*#level/);
			});
			if (colorScheme === 'light' && path === '/two-layer') await check('access-table', 'detect a missing chart table', async () => {
				const first = page.locator('figure').first();
				await first.locator('summary').click();
				await first.locator('table').evaluate((t) => t.remove());
				await rejects(checkCharts(page), /missing accessible data table/);
			});
		} finally {
			await context.close();
		}
	}
};
