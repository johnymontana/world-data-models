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
// Each file gets its own profile. After a file's checks the runner adds one of
// its own: no page threw, and nothing was requested from another origin.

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
		const newContext = async (options) => {
			const context = await browser.newContext(options);
			contexts.push(context);
			context.on('weberror', (err) => problems.push(`uncaught: ${err.error().message}`));
			context.on('request', (request) => {
				if (!/^(data|blob):/.test(request.url()) && new URL(request.url()).origin !== server.origin) problems.push(`left the origin: ${request.url()}`);
			});
			return context;
		};
		const shared = await newContext();
		const check = createCheck(entries);
		try {
			const { default: run } = await import(pathToFileURL(join(appDir, 'e2e', `${name}.mjs`)).href);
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
		await check(`${name}:clean`, 'no page threw, and every request went to the app’s own origin', async () => expect(problems.length === 0, problems.slice(0, 5).join('; ')));
		for (const context of contexts) await context.close();
	}
} finally {
	await browser?.close();
	await server.stop();
}

const failed = entries.filter((e) => !e.pass);
console.log(`\n${entries.length - failed.length}/${entries.length} checks passed.`);
process.exit(failed.length === 0 && entries.length > 0 ? 0 : 1);
