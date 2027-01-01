// Put the inundation service on a page of the app. It is built here with Vite,
// worker and module included, and served from the app's own origin.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

const TYPES = { js: 'text/javascript', wasm: 'application/wasm' };

/** Returns the page, with `globalThis.__inundation` of ../fixtures/inundation.js on it. */
export async function openInundation({ appDir, url, open }) {
	const at = new URL('__inundation/', url);
	const result = await build({
		configFile: false,
		root: appDir,
		base: at.pathname,
		logLevel: 'error',
		publicDir: false,
		worker: { format: 'es' },
		build: { write: false, rollupOptions: { input: join(appDir, 'e2e', 'fixtures', 'inundation.js'), output: { entryFileNames: 'entry.js' } } }
	});
	const files = new Map(result.output.map((o) => [o.fileName, Buffer.from(o.type === 'chunk' ? o.code : o.source)]));
	const page = await open();
	// On the context, so that what the worker fetches is served too.
	await page.context().route(`${at.href}**`, (route) => {
		const name = new URL(route.request().url()).pathname.slice(at.pathname.length);
		const body = name.startsWith('golden/') ? readFileSync(join(appDir, '../validation/inundation', name)) : files.get(name);
		return body ? route.fulfill({ body, contentType: TYPES[name.split('.').pop()] ?? 'application/octet-stream' }) : route.fulfill({ status: 404 });
	});
	await page.addScriptTag({ url: new URL('entry.js', at).href, type: 'module' });
	await page.waitForFunction(() => globalThis.__inundation);
	return { page, golden: (name) => new URL(`golden/${name}`, at).href };
}
