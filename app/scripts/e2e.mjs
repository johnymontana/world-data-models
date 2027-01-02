// Run the browser checks: every file in e2e/ (not its subdirectories).
//
//   npm run e2e                      build, serve, run them all
//   npm run e2e -- --no-build        reuse the existing build
//   npm run e2e -- fair stores       only e2e/fair.mjs and e2e/stores.mjs
//   npm run e2e -- --headed          in a window
//   BASE_PATH=/world-data-models npm run e2e     as deployed to Pages
//
// A file's default export is `async (t) => {}`, with
//   t.check(id, description, fn)   one reported check; fn throws to fail
//   t.expect(condition, message)   throw unless true
//   t.open(path, { context })      a page at a path of the app, such as 'globe'
//   t.newContext(options)          a fresh browser profile (own OPFS and cache)
//   t.browser, t.url, t.base, t.appDir
// Each file gets its own profile. The runner fails the file on a page error,
// a request to an undeclared external origin or an unhandled request to
// a declared live origin.
//
// A page that reads a live source needs that source's origin. Its check file names
// it, `export const liveOrigins = ['https://api.example.org']`, and answers every
// request to it with a route of its own. The runner stops unhandled requests to
// that source. A route can still reach the service with continue() or fetch().
// Always answer from a fixture or simulate a failure.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appDir, base, buildApp, createCheck, expect, loadPlaywright, serveApp } from '../e2e/lib/harness.mjs';

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const all = readdirSync(join(appDir, 'e2e'))
	.filter((f) => f.endsWith('.mjs'))
	.map((f) => f.slice(0, -4))
	.sort();
const unknown = wanted.filter((name) => !all.includes(name));
if (unknown.length > 0) {
	console.error(`no such check: ${unknown.join(', ')}. There are: ${all.join(', ')}`);
	process.exit(1);
}

const { chromium } = loadPlaywright();
buildApp();
const server = await serveApp();
const entries = [];
let browser;
try {
	browser = await chromium.launch({ headless: !process.argv.includes('--headed') });
	console.log(`Chromium ${browser.version()}, ${server.url}`);
	for (const name of wanted.length > 0 ? wanted : all) {
		console.log(`\n${name}`);
		const contexts = [];
		const problems = [];
		const liveOrigins = [];
		const newContext = async (options) => {
			const context = await browser.newContext(options);
			contexts.push(context);
			context.on('weberror', (err) => problems.push(`uncaught: ${err.error().message}`));
			context.on('request', (request) => {
				if (/^(data|blob):/.test(request.url())) return;
				const { origin } = new URL(request.url());
				if (origin !== server.origin && !liveOrigins.includes(origin)) problems.push(`left the origin: ${request.url()}`);
			});
			// Routes added later go first, so this one sees only what the check file did not answer.
			for (const origin of liveOrigins) {
				await context.route(`${origin}/**`, async (route) => {
					problems.push(`not answered by the check: ${route.request().url()}`);
					await route.abort();
				});
			}
			return context;
		};
		const check = createCheck(entries);
		try {
			const { default: run, liveOrigins: named = [] } = await import(pathToFileURL(join(appDir, 'e2e', `${name}.mjs`)).href);
			liveOrigins.push(...named);
			const shared = await newContext();
			await run({
				browser,
				url: server.url,
				base,
				appDir,
				check,
				expect,
				newContext,
				open: async (path = '', { context = shared } = {}) => {
					const page = await context.newPage();
					await page.goto(new URL(path, server.url).href);
					return page;
				}
			});
		} catch (err) {
			// Thrown outside a check: the file itself is broken.
			await check(`${name}:file`, 'the check file runs to its end', () => Promise.reject(err));
		}
		await check(`${name}:clean`, `no page threw, and every request went to the app’s own origin${liveOrigins.length > 0 ? ' or was answered by the check' : ''}`, async () => expect(problems.length === 0, problems.slice(0, 5).join('; ')));
		for (const context of contexts) await context.close();
	}
} finally {
	await browser?.close();
	await server.stop();
}

const failed = entries.filter((e) => !e.pass);
console.log(`\n${entries.length - failed.length}/${entries.length} checks passed.`);
process.exit(failed.length === 0 && entries.length > 0 ? 0 : 1);
