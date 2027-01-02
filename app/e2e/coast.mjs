// Charleston in Chromium, against a fresh flood fill and two directed graphs
// built from the original pack and bundle in Node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coastReference } from './lib/coast.mjs';

const workerId = 'place-charleston';
const store = 'coast-charleston';
const timeout = 360_000;

// A reverse search adds the same edges in reverse order. Allow 0.1 micrometre
// for rounding. A missing, empty or non-numeric attribute must never pass as 0.
function distance(actual, expected, label) {
	if (expected === null) return assert.equal(actual, null, label);
	assert(typeof actual === 'number' && Math.abs(actual - expected) < 1e-7, `${label}: got ${actual}, expected ${expected} m`);
}

async function read(page) {
	return page.evaluate(() => {
		const coast = window.__wdm.coast;
		const text = (name, parent = document) => parent.querySelector(`[data-testid="${name}"]`).innerText.trim();
		const rows = Array.from(document.querySelectorAll('[data-testid=access-table] tbody tr'), (row) => ({
			key: row.dataset.key,
			name: row.innerText,
			offset: text('offset', row),
			changes: [text('change-in', row), text('change-out', row)],
			raw: [row.dataset.in, row.dataset.out, row.dataset.baseIn, row.dataset.baseOut],
			shown: ['inbound', 'outbound', 'base-inbound', 'base-outbound'].map((name) => text(name, row))
		}));
		return {
			...coast.snapshot(), rows, area: text('flood-area'), count: text('closed-count'),
			workers: coast.runtime.snapshot().workers
		};
	});
}

function compare(result, expected, reference, visit) {
	const { start, hospitals, cases: [dry, today] } = reference;
	const { riseMm, areaM2, closedKeys, floodedCells } = expected;
	assert.equal(result.riseMm, riseMm);
	assert.equal(result.start, start.key);
	assert.equal(result.queueRuns, visit, 'one inundation search per visit');
	assert.equal(result.floodedCells, floodedCells);
	// Simpson quadrature in Node and the series integral in WASM differ
	// slightly. Require exact agreement on every cell count and on zero area.
	assert(Math.abs(result.areaM2 - areaM2) <= 1e-12 * areaM2, `${result.areaM2} vs ${areaM2} m²`);
	assert.equal(result.area.replace(/[,\s]|km²/g, ''), (areaM2 / 1e6).toFixed(3));
	assert.equal(result.count.replace(/[,\s]/g, ''), String(expected.closed));
	assert.equal(result.closedKeys.length, closedKeys.length);
	const closed = new Set(result.closedKeys);
	for (const key of closedKeys) assert(closed.has(key), `${riseMm} mm: missing closed segment ${key}`);

	assert.equal(result.rows.length, hospitals.length);
	assert.equal(result.dryIn.length, hospitals.length);
	assert.equal(result.dryOut.length, hospitals.length);
	hospitals.forEach(({ key, name, offset }, i) => {
		const row = result.rows.find((r) => r.key === key);
		assert(row?.name.includes(name), `missing or mislabelled hospital ${key}`);
		distance(result.dryIn[i], dry.inbound[i], `${key} dry inbound`);
		distance(result.dryOut[i], dry.outbound[i], `${key} dry outbound`);
		const lengths = [expected.inbound[i], expected.outbound[i], today.inbound[i], today.outbound[i]];
		assert.equal(row.offset.replaceAll(',', ''), Math.round(offset) + ' m', key);
		for (const [j, current] of lengths.slice(0, 2).entries()) {
			const base = lengths[j + 2];
			const extra = Math.round(current - base);
			const expectedChange = current === null ? (base === null ? 'Still unreachable' : 'Access lost')
				: base === null ? 'New access' : !extra ? 'Same distance' : (extra > 0 ? '+' : '') + extra + ' m';
			assert.equal(row.changes[j].replaceAll(',', ''), expectedChange, key + ' change ' + j);
		}
		lengths.forEach((want, j) => {
			const label = `${riseMm} mm, ${key}, ${['in', 'out', 'today in', 'today out'][j]}`;
			const raw = row.raw[j];
			assert(raw?.trim(), label);
			distance(raw === 'unreachable' ? null : Number(raw), want, label);
			assert.equal(row.shown[j].replace(/[,\s]|m$/g, ''), want === null ? 'Unreachable' : String(Math.round(want)), label);
		});
	});

	const worker = result.workers.find((w) => w.id === workerId);
	assert.equal(worker?.status, 'ready');
	assert(worker.wasmBytes > 0 && result.peakBytes >= worker.wasmBytes && result.peakBytes <= 554_000_000,
		`worker ${worker.wasmBytes} bytes, peak ${result.peakBytes} bytes`);
	return closed;
}

// Timestamp the actual input and the DOM changes in the tab, excluding the
// Playwright round trips. The canvas water mark is set after drawImage.
async function step(slider, water) {
	await slider.evaluate((input, water) => {
		const canvas = document.querySelector('[data-testid=coast-map]');
		const before = canvas.toDataURL();
		input.addEventListener('input', () => {
			const start = performance.now();
			const time = window.coastTime = {};
			const observer = new MutationObserver(() => {
				const elapsed = performance.now() - start;
				if (document.querySelector('[data-testid=access-table][data-rise="987"]')) time.table ??= elapsed;
				if (canvas.dataset.water === String(water)) time.map ??= elapsed;
				if (time.table !== undefined && time.map !== undefined) {
					observer.disconnect();
					time.changed = canvas.toDataURL() !== before;
				}
			});
			observer.observe(document.body, { subtree: true, attributes: true, childList: true });
		}, { once: true, capture: true });
	}, water);
	await slider.press('ArrowRight');
}

export default async ({ appDir, check, open, newContext }) => {
	const pack = join(appDir, '..', 'packs', store);
	const manifest = JSON.parse(readFileSync(join(pack, 'manifest.json'), 'utf8'));
	const datum = Math.round(manifest.mean_sea_level.value_m * 1000);
	const reference = await coastReference(appDir, [-11000, 0, 986, 987, 1563, 2799]);
	const [dry, today, median, , high, last] = reference.cases;
	assert.equal(dry.closed, 0);
	const context = await newContext();
	// Observe real worker termination independently of the coordinator's bookkeeping.
	await context.addInitScript((id) => {
		const live = window.coastWorkers = new Set();
		window.studyWorkers = new Map();
		window.Worker = class extends Worker {
			constructor(url, options) {
				super(url, options);
				window.studyWorkers.set(options?.name, this);
				if (options?.name === `store-host:${id}`) live.add(this);
			}
			terminate() {
				super.terminate();
				live.delete(this);
			}
		};
	}, workerId);
	const page = await open('coast', { context });
	const slider = page.getByTestId('rise');
	async function at(expected, visit = 1) {
		const rise = expected.riseMm;
		const table = page.locator(`[data-testid=access-table][data-rise="${rise}"]`);
		const map = page.locator(`canvas[data-testid=coast-map][data-water="${datum + rise}"]`);
		const error = page.locator('[data-testid=coast-error]:visible');
		for (const target of [table, map]) {
			await target.or(error).first().waitFor({ timeout });
			if (await error.isVisible()) throw new Error(await error.innerText());
		}
		const result = await read(page);
		const closed = compare(result, expected, reference, visit);
		return { result, closed };
	}
	const { result: initial } = await at(today);
	const runtime = await page.evaluateHandle(() => window.__wdm.coast.runtime);

	await check('coast-place', 'the read-only bundle has its own worker, and the map names its sources and limits', async () => {
		const stores = await runtime.evaluate((c, id) => c.snapshot().stores.filter((s) => s.worker === id), workerId);
		assert.equal(stores.length, 1);
		assert.equal(stores[0].name, store);
		assert.equal(stores[0].kind, 'bundle-readonly');
		assert.equal(stores[0].preview, 'ontology');
		assert.equal(stores[0].status, 'ready');
		assert.equal(await page.evaluate(() => window.coastWorkers.size), 1);
		const text = await page.locator('main').innerText();
		for (const term of [manifest.mean_sea_level.datum, manifest.elevation.error.mean_absolute_m, 'FaIR']) {
			assert(text.includes(String(term)), `missing ${term}`);
		}
		for (const term of [/tides/i, /surge/i, /waves/i, /defen[cs]es/i, /land motion/i, /traffic/i, /illustrative/i]) assert.match(text, term);
		const credit = await page.locator('figure').filter({ has: page.getByTestId('coast-map') }).innerText();
		assert.match(credit, /OpenStreetMap/);
		assert.match(credit, /Overture/);
		assert.match((await page.locator('main .badge.licence').allTextContents()).join(' '), /ODbL 1\.0.*share-alike/i);
	});

	await check('coast-levels', 'six levels match the independent area, closures and hospital routes both ways, then return exactly', async () => {
		assert.deepEqual(await slider.evaluate(({ min, max, step, value }) => [min, max, step, value]), ['-11000', '3000', '1', '0']);
		let previous = new Set();
		let first;
		const counts = [];
		for (const expected of reference.cases) {
			if (expected.riseMm === 987) await step(slider, datum + 987);
			else await slider.fill(String(expected.riseMm));
			const { closed, result } = await at(expected);
			for (const key of previous) assert(closed.has(key), `reopened ${key} at ${expected.riseMm} mm`);
			previous = closed;
			first ??= result;
			counts.push(closed.size);
		}
		await slider.press('Home');
		const { result: restored } = await at(dry);
		assert.deepEqual(restored.rows, first.rows);
		assert.equal(restored.areaM2, first.areaM2);
		await slider.fill('0');
		const { result } = await at(today);
		assert.deepEqual(result.rows, initial.rows);
		assert.deepEqual(result.closedKeys, initial.closedKeys);
		assert.equal(result.areaM2, initial.areaM2);
		const time = await page.evaluate(() => window.coastTime);
		assert(time.changed && time.table >= 0 && time.map >= 0, JSON.stringify(time));
		return `closed ${counts.join(', ')}. 986 → 987 mm: input to table ${time.table.toFixed(1)} ms, to map ${time.map.toFixed(1)} ms`;
	});

	await check('coast-keyboard', 'the closed roads and another exterior junction are available by keyboard', async () => {
		const roads = page.getByTestId('closed-roads');
		await roads.locator('summary').press('Enter');
		await roads.getByRole('listitem').first().waitFor();
		assert.equal(await roads.getByRole('listitem').count(), today.closed);
		await roads.locator('summary').press('Enter');
		const start = page.getByTestId('start-point');
		await start.press('ArrowDown');
		await page.waitForFunction((key) => {
			const current = window.__wdm.coast.snapshot()?.start;
			return current && current !== key;
		}, reference.start.key, { timeout });
		assert.equal(await start.evaluate((select) => select.selectedIndex), 1);
		const other = await read(page);
		assert.notDeepEqual(other.rows.map((r) => r.raw), initial.rows.map((r) => r.raw));
		await start.press('Home');
		await page.waitForFunction((key) => window.__wdm?.coast?.snapshot()?.start === key, reference.start.key, { timeout });
		assert.deepEqual((await at(today)).result.rows, initial.rows);
	});

	await check('coast-scenario', 'assessed rises from the pack through 2150 give the same access as fixed rises', async () => {
		const [columns, ...rows] = readFileSync(join(pack, manifest.sea_level.file), 'utf8').trim().split(/\r?\n/).map((row) => row.split(','));
		await page.getByTestId('scenario-mode').press('Space');
		await page.getByTestId('coast-scenario').selectOption('ssp585');
		for (const [year, quantile, expected] of [['2100', 'p50', median], ['2100', 'p95', high], ['2150', 'p95', last]]) {
			const row = rows.find(([s, y]) => s === 'ssp585' && y === year);
			assert.equal(Number(row[columns.indexOf(quantile + '_mm')]), expected.riseMm);
			await page.getByTestId('coast-year').selectOption(year);
			await page.getByTestId('coast-quantile').selectOption(quantile);
			await at(expected);
		}
		const text = await page.locator('main').innerText();
		assert.match(text, /assessed/i);
		assert.match(text, /stress test/i);
		return `peak place worker WASM ${(await read(page)).peakBytes} bytes`;
	});

	await check('coast-trace', 'the settled level records the gauge, model, pack and selected year and quantile', async () => {
		const panel = page.getByTestId('lineage');
		await panel.locator(':scope > summary').press('Enter');
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout });
		assert.match(await panel.getByTestId('trace-model').innerText(), /wdm-inundation/);
		assert.match(await panel.getByTestId('trace-entry').innerText(), /Connected inundation/);
		assert.match(await panel.getByTestId('trace-scenario').innerText(), /SSP5-8.5/);
		assert.equal(await panel.getByTestId('pack-name').innerText(), store);
		assert.equal(await panel.getByTestId('pack-changed').count(), 0);
		const inputs = JSON.parse(await panel.getByTestId('trace-json').textContent());
		assert.deepEqual(inputs, {
			place: manifest.place.id, neighbours: 8, datum: manifest.mean_sea_level.datum, gaugePeriod: manifest.mean_sea_level.period,
			riseMm: last.riseMm, waterMm: datum + last.riseMm, projectionYear: 2150, quantile: 'p95'
		});
		await panel.locator(':scope > summary').press('Enter');
	});

	await check('coast-phone', 'on a phone the map fits and the wide hospital table scrolls independently', async () => {
		const size = page.viewportSize();
		await page.setViewportSize({ width: 360, height: 780 });
		try {
			await page.waitForFunction(() => document.querySelector('[data-testid=coast-map]')?.getBoundingClientRect().width <= 360);
			const { content, width, scroll } = await page.evaluate(() => {
				const table = document.querySelector('[data-testid=access-table]').parentElement;
				return { content: document.documentElement.scrollWidth, width: innerWidth, scroll: table.scrollWidth > table.clientWidth };
			});
			assert(content <= width && scroll, JSON.stringify({ content, width, scroll }));
		} finally {
			if (size) await page.setViewportSize(size);
		}
	});

	await check('coast-crash', 'a killed worker gives a visible explanation or recovers and handles another rise', async () => {
		const before = await runtime.evaluate((c, id) => c.snapshot().workers.find((w) => w.id === id), workerId);
		assert.equal(before.status, 'ready');
		await runtime.evaluate((c, id) => c.injectFailure(id, 'crash'), workerId);
		const error = page.getByTestId('coast-error');
		if (await error.isVisible()) {
			const message = await error.innerText();
			assert.match(message, /worker|store|router|bundle/i);
			return message;
		}
		const after = await runtime.evaluate((c, id) => c.snapshot().workers.find((w) => w.id === id), workerId);
		assert.equal(after.restarts, before.restarts + 1);
		await page.getByTestId('coast-year').selectOption('2100');
		await at(high);
	});

	await check('coast-leave', 'leaving for Start removes the store and terminates its worker', async () => {
		await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Start', exact: true }).click();
		await page.waitForFunction(() => document.title.startsWith('Start'));
		await page.waitForFunction(({ runtime, id, store }) => {
			const { workers, stores } = runtime.snapshot();
			return !workers.some((w) => w.id === id) && !stores.some((s) => s.name === store) && window.coastWorkers.size === 0;
		}, { runtime, id: workerId, store }, { timeout });
	});
	await check('coast-silent', 'silent map and road worker termination lead to usable text and an explicit failure', async () => {
		await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Coastal flooding' }).click();
		// The shared model worker counts searches across both visits.
		await at(today, 2);
		// Only skip idle time after a message to a terminated worker.
		await page.clock.install();
		await page.evaluate(() => window.studyWorkers.get('coast-map').terminate());
		await slider.press('ArrowRight');
		await page.locator('[data-testid=access-table][data-rise="1"]').waitFor({ timeout });
		await page.waitForFunction(() => !document.querySelector('[data-testid=coast-map]').hasAttribute('data-water'));
		await page.clock.fastForward(61_000);
		await page.getByTestId('map-error').waitFor();
		assert.equal(await page.locator('[data-testid=access-table] tbody tr').count(), reference.hospitals.length);
		await page.evaluate(() => window.studyWorkers.get('coast-access').terminate());
		await slider.press('ArrowRight');
		await page.getByText(/Updating routes and depths/).waitFor();
		await page.clock.fastForward(61_000);
		await page.getByTestId('coast-error').filter({ hasText: 'road calculation stopped' }).waitFor();
	});
	await runtime.dispose();
};
