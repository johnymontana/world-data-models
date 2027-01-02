// First visit to the lab, before a model or graph is needed.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readPack, temperatureHeadline, temperatureTerms } from './observations.mjs';

export default async ({ appDir, check, expect, newContext, open, url }) => {
	// Listen on the fresh context before navigation to count the document and worker requests too.
	const context = await newContext();
	const requests = [];
	context.on('request', (request) => requests.push(request));
	const page = await open('', { context });
	const temperature = page.getByTestId('start-temperature');
	await temperature.getByTestId('latest').waitFor();

	await check('start-size', 'the first screen transfers under 5 MB and never requests the graph engine', async () => {
		await page.waitForLoadState('networkidle');
		const sizes = await Promise.all(requests.map((request) => request.sizes()));
		const bytes = sizes.reduce((sum, s) => sum + s.responseHeadersSize + s.responseBodySize, 0);
		const report = `${bytes} bytes across ${sizes.length} requests`;
		const engine = requests.find((request) => /relate_bg[^/]*\.wasm$/.test(new URL(request.url()).pathname));
		expect(!engine, `${report}, including ${engine?.url()}`);
		expect(requests.some((r) => r.isNavigationRequest()) && bytes > 0 && bytes < 5_000_000, report);
		return report;
	});

	await check('start-temperature', 'the year, warming and dataset range agree with both Observations and the pack', async () => {
		const { manifest, series } = readPack(appDir);
		const expected = temperatureHeadline(series);
		for (const [id, [, words]] of Object.entries(temperatureTerms)) {
			const { title } = manifest.files.find((f) => f.id === id);
			const item = temperature.getByRole('listitem').filter({ has: page.getByRole('link', { name: title, exact: true }) });
			if (series[id].has(expected.year)) {
				const badge = item.locator('.licence');
				expect(await badge.isVisible(), `missing licence next to ${title}`);
				expect((await badge.textContent()) === `Licence of ${title}: ${words}`, `incorrect licence next to ${title}`);
			} else expect((await item.count()) === 0, `${title} did not contribute in ${expected.year}`);
		}
		const observations = await open('observations');
		const headline = observations.getByTestId('indicator-temperature').getByTestId('headline');
		await headline.waitFor();
		for (const [name, element] of [['Start', temperature], ['Observations', headline]]) {
			const year = await element.getAttribute('data-year');
			expect(year === String(expected.year) && (await element.innerText()).includes(year), `${name} shows ${year}, expected ${expected.year}`);
			expect((await element.innerText()).includes(`${expected.count} datasets`), `${name} should count ${expected.count} datasets`);
			for (const field of ['latest', 'low', 'high']) {
				const shown = await element.getByTestId(field).innerText();
				expect(shown === expected[field], `${name} ${field}: ${shown}, expected ${expected[field]}`);
			}
		}
		return `${expected.year}: ${expected.latest} °C (${expected.low} to ${expected.high})`;
	});

	// Compare the visible text and full destinations, including the deployment's base path.
	const links = (id) => page.getByTestId(id).getByRole('link').evaluateAll((all) =>
		all.map((a) => ({ href: a.href, text: a.innerText.replace(/\s+/g, ' ').trim() }))
	);
	await check('start-pages', 'every registered page has its title, description and link on Start', async () => {
		const files = readdirSync(join(appDir, 'src', 'routes'), { recursive: true }).filter((path) => basename(path) === 'page.meta.ts');
		const nav = page.getByRole('navigation', { name: 'Pages' });
		const pages = await nav.getByRole('link').evaluateAll((all) => all.map((a) => ({ href: a.href, title: a.innerText, description: a.title })));
		const shown = await links('start-pages');
		expect(pages.length === files.length && shown.length === files.length, `${files.length} registered, ${pages.length} in navigation, ${shown.length} on Start`);
		expect(pages[0].title === 'Start' && pages[0].href === url, `first link: ${JSON.stringify(pages[0])}`);
		for (const { href, title, description } of pages) {
			expect(description && shown.some((a) => a.href === href && a.text === `${title} ${description}`), `${title} at ${href} with "${description}"`);
		}
		return `${pages.length} pages`;
	});

	await check('start-experiments', 'the experiment questions and links match the knowledge entries', async () => {
		const dir = join(appDir, '..', 'knowledge', 'entries', 'experiments');
		const entries = readdirSync(dir).filter((file) => file.endsWith('.json')).map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')));
		const shown = await links('start-experiments');
		expect(entries.length > 0 && entries.length === shown.length, `${entries.length} entries, ${shown.length} links`);
		for (const { id, name, summary } of entries) {
			const href = new URL(`experiments/${id.replace(/^experiment-/, '')}`, url).href;
			expect(shown.some((a) => a.href === href && a.text === `${name} ${summary}`), `${name} at ${href}`);
		}
		return entries.map((e) => e.name).join(' ');
	});

	await check('start-access', 'there is one first-level heading, no skipped heading level and Tab reaches every link', async () => {
		const levels = await page.getByRole('heading').evaluateAll((all) => all.map((h) => Number(h.tagName.slice(1))));
		expect(levels[0] === 1 && levels.slice(1).every((level, i) => level >= 2 && level <= levels[i] + 1), `heading levels: ${levels}`);
		// Count individual links, including repeated destinations in the navigation and the page.
		const count = await page.locator('a[href]').count();
		const stops = await page.locator('a[href], button, input, select, textarea, summary, [tabindex]').count();
		const reached = new Set();
		for (let i = 0; i < stops && reached.size < count; i++) {
			await page.keyboard.press('Tab');
			const index = await page.evaluate(() => [...document.links].indexOf(document.activeElement));
			if (index >= 0) reached.add(index);
		}
		expect(reached.size === count, `Tab reached ${reached.size} of ${count} links`);
		return `${count} links`;
	});

	await check('start-indicator-link', 'the Sea level link reaches its heading when observations arrive after navigation', async () => {
		let release;
		const gate = new Promise((resolve) => { release = resolve; });
		await page.route(/observations\/manifest\.json$/, async (route) => {
			await gate;
			await route.continue();
		});
		try {
			await page.getByTestId('start-sea-level').locator('h3 a').click();
			await page.getByRole('heading', { name: 'Where are we now?' }).waitFor();
		} finally {
			release();
		}
		await page.locator('#sea-level h2').waitFor();
		await page.waitForFunction(() => {
			const top = document.querySelector('#sea-level h2')?.getBoundingClientRect().top;
			return location.hash === '#sea-level' && top >= -1 && top < innerHeight;
		});
	});
};
