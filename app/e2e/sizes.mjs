// On disk for GitHub Pages, over the wire for a fresh visit to each page.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SITE_LIMIT = 1_000_000_000;

function diskBytes(path) {
	const stat = lstatSync(path);
	if (stat.isFile()) return stat.size;
	if (!stat.isDirectory()) throw new Error(`Unexpected entry in the build: ${path}`);
	return readdirSync(path).reduce((sum, name) => sum + diskBytes(join(path, name)), 0);
}

// Register on the context before navigation to see the document and workers.
// Count repeated requests separately. A cache hit can have zero bytes on the wire.
function watch(context) {
	const pending = new Set();
	const sizes = new Map();
	const failures = [];
	let changed = () => {};
	context.on('request', (request) => {
		if (!/^https?:/.test(request.url())) return;
		pending.add(request);
		changed();
	});
	context.on('requestfailed', (request) => {
		if (!pending.delete(request)) return;
		failures.push(`${request.url()} ${request.failure()?.errorText}`);
		changed();
	});
	context.on('requestfinished', async (request) => {
		if (!pending.has(request)) return;
		try {
			const status = (await request.response()).status();
			if (status >= 400) throw new Error(`HTTP ${status}`);
			const { responseHeadersSize, responseBodySize } = await request.sizes();
			const bytes = responseHeadersSize + responseBodySize;
			if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`invalid transfer size ${bytes}`);
			sizes.set(request, bytes);
		} catch (error) {
			failures.push(`${request.url()} ${error.message}`);
		} finally {
			pending.delete(request);
			changed();
		}
	});

	// After the page has produced its first results, check for another burst of
	// requests. The first networkidle can occur while a model is still running.
	return async () => {
		const { promise, resolve, reject } = Promise.withResolvers();
		let quiet;
		const deadline = setTimeout(() => {
			const urls = [...pending].map((r) => r.url()).slice(0, 5);
			reject(new Error(`Transfers did not settle. Awaiting ${pending.size} request sizes: ${urls.join(', ')}`));
		}, 30_000);
		changed = () => {
			clearTimeout(quiet);
			if (failures.length) reject(new Error(failures.join('\n')));
			else if (!pending.size) quiet = setTimeout(resolve, 500);
		};
		try {
			changed();
			await promise;
			return sizes;
		} finally {
			changed = () => {};
			clearTimeout(quiet);
			clearTimeout(deadline);
		}
	};
}

// Every route needs its heading. Some pages fetch more after the first render,
// e.g. the engine for storing a finished run, even with the details closed.
export async function ready(page, path) {
	await page.getByRole('heading', { level: 1 }).waitFor();
	const wait = { state: 'attached', timeout: 90_000 };
	if (path === '/') await page.getByTestId('start-temperature').getByTestId('latest').waitFor();
	if (path === '/stores') await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor(wait);
	if (path === '/knowledge') await page.getByTestId('counts').waitFor(wait);
	if (path === '/runs') await page.getByTestId('empty').waitFor(wait);
	if (path === '/degree-days') await page.locator('[data-testid=city]:enabled').waitFor(wait);
	if (path === '/kaya') await page.getByTestId('change').waitFor(wait);
	if (path === '/stock-turnover') await page.locator('[data-testid=compare]:enabled').waitFor(wait);
	if (path === '/observations') await page.locator('[data-testid=model-status][data-status=ready]').waitFor(wait);
	if (path === '/globe') await page.locator('[data-testid=region-table] tbody tr').first().waitFor(wait);
	if (path === '/coast') await page.getByTestId('run-id').first().waitFor({ state: 'attached', timeout: 360_000 });
	if (['/fair', '/globe', '/energy-balance', '/two-layer', '/carbon-budget'].includes(path)) {
		await page.getByTestId('run-id').first().waitFor(wait);
	}
}

export default async ({ appDir, base, check, expect, newContext, open, url }) => {
	await check('site-size', 'the built site fits on GitHub Pages', () => {
		const bytes = diskBytes(join(appDir, 'build'));
		const report = `app/build/ ${bytes} bytes, limit ${SITE_LIMIT}`;
		expect(bytes > 0 && bytes <= SITE_LIMIT, report);
		return report;
	});

	let pages = [];
	async function visit(href) {
		const path = new URL(href).pathname.slice(base.length);
		const context = await newContext();
		try {
			const collect = watch(context);
			const page = await open(href, { context });
			const nav = page.getByRole('navigation', { name: 'Pages' });
			const current = await nav.locator('[aria-current=page]').evaluate((a) => a.href);
			expect(current === href, `Opened ${current} instead of ${href}`);
			if (href === url) {
				const links = await nav.getByRole('link').evaluateAll((all) => all.map((a) => a.href));
				expect(links.includes(url) && links.includes(new URL('stores', url).href) &&
					links.every((link) => link.startsWith(url)), `Unexpected navigation: ${links}`);
				pages = links.filter((link) => link !== url);
			}
			await ready(page, path);
			const sizes = await collect();
			const requests = [...sizes.keys()];
			const bytes = [...sizes.values()].reduce((sum, size) => sum + size, 0);
			const report = `${path} ${bytes} bytes across ${sizes.size} requests`;
			expect(requests.some((r) => r.isNavigationRequest()) && bytes > 0, report);
			if (href === url) {
				const engine = requests.find((request) => /relate_bg[^/]*\.wasm$/.test(new URL(request.url()).pathname));
				expect(!engine, `${report}, including ${engine?.url()}`);
				expect(bytes < 5_000_000, `${report}, must be under 5000000`);
			}
			if (path === '/stores') {
				// Only the store host worker reads this file on Stores.
				const seed = new URL('packs/knowledge/nodes.Model.jsonl', url).href;
				expect(requests.some((r) => r.url() === seed && sizes.get(r) > 0), `${report}, missing worker transfer ${seed}`);
			}
			return report;
		} finally {
			await context.close();
		}
	}

	await check('start-size', 'the first screen transfers under 5 MB and never requests the graph engine', () => visit(url));
	for (const href of pages) {
		const path = new URL(href).pathname.slice(base.length);
		await check(`size-${path.slice(1)}`, `fresh visit to ${path}`, () => visit(href));
	}
};
