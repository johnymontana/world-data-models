// npm run spike:store-upgrade -- ../old-build build
// Build both directories with the same BASE_PATH and set it here too.
// OPFS belongs to an origin and a profile. Keep both, replace the whole browser.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { base, loadPlaywright } from '../e2e/lib/harness.mjs';

const args = process.argv.slice(2);
if (args.length !== 2) throw new Error('Usage: npm run spike:store-upgrade -- OLD_BUILD NEW_BUILD');
const [oldBuild, newBuild] = args.map((dir) => realpathSync(dir));
assert.notEqual(oldBuild, newBuild, 'Use separate directories for the two builds.');
for (const dir of [oldBuild, newBuild]) assert(existsSync(join(dir, 'index.html')), `No index.html in ${dir}`);

const { chromium } = loadPlaywright();
const marker = randomUUID();
const profile = mkdtempSync(join(tmpdir(), 'wdm-store-upgrade-'));

async function visit(outDir, previous) {
	const server = await preview({
		configFile: false,
		envDir: false,
		base: base || '/',
		build: { outDir },
		preview: {
			host: '127.0.0.1', port: previous?.port ?? 0, strictPort: true,
			headers: { 'Cache-Control': 'no-store' }
		}
	});
	let context;
	try {
		const { port } = server.httpServer.address();
		const origin = `http://127.0.0.1:${port}`;
		if (previous) assert.equal(port, previous.port);
		context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block' });
		// Routing also disables Chromium's HTTP cache, even across the restart.
		await context.route('**/*', (route) =>
			new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
		);
		const page = await context.newPage();
		const stores = existsSync(join(outDir, 'stores.html')) ? 'stores' : '';
		await page.goto(`${origin}${base}/${stores}`);
		await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 60_000 });
		const rt = (method, ...args) => page.evaluate(([m, a]) => globalThis.__wdm.constellation[m](...a), [method, args]);
		const workspace = (await rt('snapshot')).stores.find((s) => s.name === 'workspace');
		assert.equal(workspace?.kind, 'opfs');
		assert.equal(workspace.status, 'ready', workspace.detail);

		let commit;
		if (!previous) {
			commit = await rt('execute', 'workspace',
				'CREATE (:UpgradeProbe {key: $marker})-[:LINK {weight: 0.5}]->(:UpgradeProbe {key: "target"})', { marker });
		}
		const counts = await rt('stats', 'workspace');
		assert.deepEqual(counts, previous?.counts ?? { nodes: 2, relationships: 1 });
		const { rows } = await rt('query', 'workspace',
			'MATCH (a:UpgradeProbe)-[r:LINK]->(b:UpgradeProbe) RETURN a.key AS source, r.weight AS weight, b.key AS target');
		assert.deepEqual(rows, [{ source: marker, weight: 0.5, target: 'target' }]);

		// Only write with the new build once it has read the old graph intact.
		if (previous) {
			commit = await rt('execute', 'workspace', 'MATCH (a:UpgradeProbe {key: $marker}) SET a.reopened = true', { marker });
		}
		const { bookmark } = commit;
		assert.match(bookmark, /^relate:\d+$/);
		if (previous) assert(BigInt(bookmark.slice(7)) > BigInt(previous.bookmark.slice(7)), `Bookmark did not advance: ${previous.bookmark} → ${bookmark}`);

		// Checkpoint the store and release the file handles. Its OPFS files remain.
		await rt('removeStore', 'workspace');
		console.log(`${previous ? 'Reopened' : 'Wrote'} workspace at ${origin} with ${outDir}`, counts, bookmark);
		return { port, counts, bookmark };
	} finally {
		await Promise.all([context?.close(), server.close()]);
	}
}

try {
	const written = await visit(oldBuild);
	await visit(newBuild, written);
} finally {
	rmSync(profile, { recursive: true, force: true });
}
