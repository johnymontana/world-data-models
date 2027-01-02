// Observe the requests, including worker requests, independently of the list
// the page maintains. A separate browser profile for each page keeps one
// page's cache, open stores and licence labels from hiding another's omissions.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeLicence } from '../src/lib/packs/licence.ts';

const wait = { timeout: 90_000 };
async function links(inPage) {
	const found = inPage.getByRole('link');
	await found.first().waitFor();
	return found.evaluateAll((all) => all.map((a) => a.href));
}

function watch(context) {
	const requests = new Map();
	context.on('request', (request) => {
		const key = new URL(request.url()).pathname;
		if (!requests.has(key)) requests.set(key, request);
	});
	return requests;
}

// Wait for the result, including lazy reads that only start after an action.
async function ready(page, path) {
	await page.getByRole('heading', { level: 1 }).waitFor();
	if (path === '/') await page.getByTestId('start-temperature').getByTestId('latest').waitFor(wait);
	if (path === '/stores') await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor(wait);
	if (path === '/knowledge') await page.getByTestId('counts').waitFor(wait);
	if (path === '/runs') await page.getByTestId('empty').waitFor(wait);
	if (path === '/degree-days') await page.locator('[data-testid=city]:enabled').waitFor(wait);
	if (path === '/kaya') {
		await page.getByTestId('share').waitFor(wait);
	}
	if (path === '/observations') await page.locator('[data-testid=model-status][data-status=ready]').waitFor(wait);
	if (path === '/fair') {
		await page.getByTestId('ar6-note').waitFor(wait);
		await page.locator('[data-testid=recorded][data-stored=true]').waitFor(wait);
	}
	// The run is recorded once the map, the streets and the first result are there.
	if (path === '/coast') await page.getByTestId('run-id').first().waitFor({ state: 'attached', timeout: 360_000 });
	if (path === '/globe') await page.locator('[data-testid=region-table] tbody tr').first().waitFor(wait);
	if (path === '/two-layer') {
		await page.getByTestId('scenario-fair').check(wait);
		await page.getByTestId('fair-line').waitFor(wait);
	}
	if (path === '/stock-turnover') await page.getByTestId('compare').click(wait);
	if (path === '/stock-turnover' || path === '/carbon-budget') await page.locator('[data-testid=fair-status][data-status=ready]').waitFor(wait);
	if (path === '/energy-balance') {
		const panel = page.getByTestId('lineage-climate');
		await panel.getByTestId('run-id').waitFor({ ...wait, state: 'attached' });
		await panel.locator('summary').first().click();
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor(wait);
	}
	if (path.startsWith('/experiments/')) {
		await page.locator('[data-testid=evidence][data-state=ready]').waitFor(wait);
		await page.locator('[data-testid=status][data-state=ready], [data-testid=verdict]').first().waitFor({ ...wait, state: 'attached' });
	}
}

async function openSection(page, expect) {
	const section = page.getByTestId('data-licences');
	const summary = section.locator(':scope > summary');
	await summary.waitFor();
	expect((await summary.innerText()).trim() === 'Data and licences', 'the section has no name');
	await summary.focus();
	expect(await summary.evaluate((node) => document.activeElement === node && node.tabIndex >= 0), 'the summary is outside the tab order');
	await page.keyboard.press('Enter');
	await page.locator('details[data-testid=data-licences][open]').waitFor();
	return section;
}

// Read only visible badges. Their hidden prefixes give a screen reader the
// source of the data and are separate from the label returned by describeLicence.
async function label(wrapper) {
	const badge = wrapper.locator('.licence:visible');
	return badge.evaluate((el) => {
		const copy = el.cloneNode(true);
		copy.querySelectorAll('.visually-hidden').forEach((node) => node.remove());
		return copy.textContent.trim();
	});
}

async function verify(section, requests, expect) {
	const names = [];
	for (const [path, request] of requests) {
		const bundle = /\/bundles\/[^/]+\.json$/.test(path);
		if (!bundle && !path.endsWith('/manifest.json')) continue;
		const response = await request.response();
		expect(response?.ok(), `${path} gave ${response?.status() ?? 'no response'}`);
		const json = await response.json();
		const manifest = bundle ? json.build ?? json.pack : json;
		const name = manifest.pack ?? manifest.name;
		// A bundle and the pack it was built from can share a name: go by the address.
		const pack = section.locator('[data-pack]').filter({ has: section.page().locator(`a[href$="${path}"]`) });
		const title = manifest.title ?? name;
		expect((await pack.locator('[data-pack-title]:visible').innerText()).trim() === title, `${path} missing title “${title}”`);
		if (manifest.licence) {
			const want = describeLicence(manifest).label;
			const got = await label(pack.locator('[data-pack-licence]'));
			expect(got === want, `${name} licence “${got}”, expected “${want}”`);
		}

		const used = (manifest.files ?? manifest.parts ?? []).filter((file) => file.licence && requests.has(new URL(file.path ?? file.file, request.url()).pathname));
		const shown = await pack.locator('[data-file]:has([data-file-licence])').evaluateAll((rows) => rows.map((r) => r.dataset.file));
		const paths = used.map((f) => f.path ?? f.file);
		expect(shown.length === paths.length && paths.every((p) => shown.includes(p)), `${name} lists ${shown}, read ${paths}`);
		expect(manifest.licence || used.length > 0, `${name} has no licence to check`);
		for (const file of used) {
			const part = file.path ?? file.file;
			const row = pack.locator(`[data-file="${part}"]`);
			if (file.title) expect((await row.innerText()).includes(file.title), `${name}/${part} missing “${file.title}”`);
			const want = describeLicence(file).label;
			const got = await label(row.locator('[data-file-licence]'));
			expect(got === want, `${name}/${part} licence “${got}”, expected “${want}”`);
		}
		names.push(name);
	}
	return names;
}

export default async ({ appDir, base, check, expect, newContext, open, url }) => {
	const pages = new Set([url]);
	for (const href of pages) {
		const path = new URL(href).pathname.slice(base.length);
		await check(`licences-${path.slice(1).replaceAll('/', '-') || 'start'}`, `${path} names its packs and labels the files it reads`, async () => {
			const context = await newContext();
			try {
				const requests = watch(context);
				const page = await open(href, { context });
				const nav = page.getByRole('navigation', { name: 'Pages' });
				if (href === url) {
					const routes = await links(nav);
					expect(routes.includes(url) && routes.includes(new URL('stores', url).href) && routes.every((r) => r.startsWith(url)), `Unexpected navigation: ${routes}`);
					for (const route of routes) pages.add(route);
				}
				if (path === '/experiments') {
					const experiments = await links(page.getByTestId('experiments'));
					expect(experiments.length && experiments.every((r) => r.startsWith(href + '/')), `Unexpected experiments: ${experiments}`);
					for (const experiment of experiments) pages.add(experiment);
				}
				await ready(page, path);
				if (![...requests.keys()].some((key) => key.endsWith('/manifest.json') || key.includes('/bundles/'))) {
					expect(['/experiments', '/runs', '/import'].includes(path), `no manifest requested on ${path}`);
					return 'No pack requested';
				}
				const section = await openSection(page, expect);
				if (path === '/kaya') {
					// Keep the disclosure open as another data set arrives.
					expect(await section.locator('[data-pack=emissions-by-gas]').count() === 0, 'gas terms before opening the panel');
					await page.getByTestId('gases').locator('summary').press('Enter');
					await page.getByTestId('gas-table').waitFor(wait);
					await section.locator('[data-pack=emissions-by-gas]').waitFor();
					const history = await section.locator('[data-file="countries.csv"]').innerText();
					expect(history.includes('CC BY 3.0 IGO') && history.includes('CC BY 4.0'), 'missing population or GDP terms');
				}
				const names = await verify(section, requests, expect);
				expect(names.length > 0, 'no manifest checked');
				if (path === '/fair') {
					const text = await section.locator('[data-pack=scenarios]').innerText();
					expect(text.includes('share-alike') && text.includes('some inputs have no named licence'), 'missing scenario restrictions');
					// Within the same document the next page can use the worker's
					// existing scenario. The AR6 comparison belongs only to FaIR.
					const cached = new Map([...requests].filter(([key]) => key.startsWith(base + '/model-packs/scenarios/')));
					await section.locator(':scope > summary').press('Enter');
					await nav.getByRole('link', { name: 'Two-layer', exact: true }).click();
					await ready(page, '/two-layer');
					const next = await openSection(page, expect);
					expect((await verify(next, cached, expect)).includes('scenarios'), 'no cached scenario checked');
					expect((await next.locator('[data-pack=ar6-warming]').count()) === 0, 'AR6 warming stayed after leaving FaIR');
				}
				if (path === '/globe') {
					const cached = new Map([...requests].filter(([key]) => key.startsWith(base + '/model-packs/scenarios/')));
					await nav.getByRole('link', { name: 'FaIR', exact: true }).click();
					await ready(page, '/fair');
					const next = await openSection(page, expect);
					expect((await verify(next, cached, expect)).includes('scenarios'), 'no scenario after leaving the map');
				}
				if (path === '/carbon-budget') {
					const text = await section.locator('[data-pack=ar6-budgets]').innerText();
					expect(text.includes('IPCC terms') && text.includes('no open licence'), 'missing IPCC terms');
				}
				if (path === '/stores') {
					expect(names.includes('knowledge') && names.includes('atlas-native'), 'missing knowledge or native atlas');
					expect(requests.has(base + '/packs/knowledge/nodes.Model.jsonl'), 'no knowledge files observed in the worker');
				}
				return names.join(', ');
			} finally {
				await context.close();
			}
		});
	}

	await check('licences-stores-bundle', 'Stores names the knowledge bundle and the sample atlas when the native atlas is unavailable', async () => {
		const context = await newContext();
		try {
			const requests = watch(context);
			const absent = base + '/bundles/atlas-native.json';
			await context.route('**/bundles/atlas-native.json', (route) => route.fulfill({ status: 404, body: '' }));
			const page = await open('stores?knowledge=bundle', { context });
			await ready(page, '/stores');
			const section = await openSection(page, expect);
			expect((await requests.get(absent)?.response())?.status() === 404, 'the atlas fallback was not exercised');
			requests.delete(absent);
			expect(requests.has(base + '/bundles/knowledge.rl') && requests.has(base + '/packs/atlas/manifest.json'), 'the bundle or the sample is missing');
			const names = await verify(section, requests, expect);
			expect(names.includes('knowledge') && names.includes('atlas'), `found ${names}`);
			expect((await section.locator('[data-pack=atlas-native]').count()) === 0, 'the unavailable atlas is listed');
			return names.join(', ');
		} finally {
			await context.close();
		}
	});

	await check('licences-stores-incomplete', 'a knowledge report without its pack falls back to the verified files', async () => {
		const context = await newContext();
		try {
			const requests = watch(context);
			const report = JSON.parse(readFileSync(join(appDir, 'static/bundles/knowledge.json'), 'utf8'));
			delete report.pack;
			await context.route('**/bundles/knowledge.json', (route) => route.fulfill({ json: report }));
			const page = await open('stores?knowledge=bundle', { context });
			await ready(page, '/stores');
			expect(requests.delete(base + '/bundles/knowledge.json'), 'did not request the incomplete report');
			expect(!requests.has(base + '/bundles/knowledge.rl'), 'read the bundle without its terms');
			expect(requests.has(base + '/packs/knowledge/manifest.json'), 'no pack fallback');
			expect((await verify(await openSection(page, expect), requests, expect)).includes('knowledge'), 'no knowledge licence');
		} finally {
			await context.close();
		}
	});

	await check('licences-unknown', 'a new licence is flagged and the city still fills in its coordinates', async () => {
		const context = await newContext();
		const read = (name) => JSON.parse(readFileSync(join(appDir, 'static/packs/cities', name), 'utf8'));
		const unknown = 'LicenseRef-Unrecognised';
		await context.route('**/packs/cities/manifest.json', (route) => route.fulfill({ json: { ...read('manifest.json'), licence: unknown } }));
		const page = await open('degree-days', { context });
		await ready(page, '/degree-days');
		const section = await openSection(page, expect);
		const got = await label(section.locator('[data-pack=cities] [data-pack-licence]'));
		expect(got === `${unknown} · not recognised, check its terms`, got);
		const [city] = read('cities.json');
		await page.getByTestId('city').selectOption(String(city.id));
		for (const axis of ['latitude', 'longitude']) {
			const value = await page.getByTestId(axis).inputValue();
			expect(value && Number(value) === Math.round(city[axis] * 100) / 100, `${axis} is “${value}”`);
		}
	});
};
