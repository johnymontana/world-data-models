// The library module for a browser check. No page imports anything yet, so the
// module is bundled here and mounted on a page that opens no store. It starts
// the store host of the build.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

/** A page that opens no store, to mount the library on: it runs no model, so it records nothing either. */
export const QUIET_PAGE = 'kaya';

/** The source of a script that puts fixtures/library.js into a page, as `globalThis.__library`. */
export async function bundleLibrary(appDir, base) {
	const assets = join(appDir, 'build', '_app', 'immutable');
	const built = (pattern) => {
		const found = readdirSync(assets, { recursive: true }).filter((file) => pattern.test(file));
		if (found.length !== 1) throw new Error(`${found.length} files of the build match ${pattern}`);
		return JSON.stringify(`${base}/_app/immutable/${found[0]}`);
	};
	const modules = {
		'$app/paths': `export const asset = (path) => ${JSON.stringify(`${base}/`)} + path;`,
		// What Vite makes of runtime/spawn.ts in the build.
		'./spawn': `export const engineWasmUrl = ${built(/relate_bg[^/]*\.wasm$/)};
			export const spawnStoreHost = (id) => new Worker(${built(/host\.worker[^/]*\.js$/)}, { type: 'module', name: id });`
	};
	const [result] = await build({
		configFile: false,
		root: appDir,
		logLevel: 'error',
		publicDir: false,
		plugins: [{ name: 'app-modules', enforce: 'pre', resolveId: (id) => (id in modules ? `\0${id}` : null), load: (id) => modules[id.slice(1)] ?? null }],
		build: { write: false, lib: { entry: join(appDir, 'e2e', 'fixtures', 'library.js'), formats: ['iife'], name: 'libraryFixture' } }
	});
	return result.output.find((o) => o.type === 'chunk' && o.isEntry).code;
}

/** Put the bundled library into a page that is open. */
export async function mountLibrary(page, code) {
	await page.getByRole('heading', { level: 1 }).waitFor();
	await page.addScriptTag({ content: code });
	return page;
}

/** Call a method of the library in the page; an error comes back as `{ error }`. */
export const callLibrary = (page, method, ...args) =>
	page.evaluate(([m, a]) => globalThis.__library.library[m](...a).then((value) => ({ value }), (err) => ({ error: err.message, name: err.name })), [method, args]);
