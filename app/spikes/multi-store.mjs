// Spike 2: four stores in one tab, measured in a real browser.
//
// Builds the app, serves it with `vite preview`, drives it in Chromium and
// checks the multi-store runtime end to end. Results are printed and written
// to docs/spikes/02-multi-store.results.json.
//
//   npm run spike:multi-store                       build, then run
//   npm run spike:multi-store -- --no-build         reuse the existing build
//   BASE_PATH=/world-data-models npm run spike:multi-store    as deployed to Pages
//
// Playwright and Chromium are expected to be installed globally; they are not
// dependencies of the app.

import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { appDir, base, buildApp, createCheck, expect, loadPlaywright, serveApp } from '../e2e/lib/harness.mjs';

const { chromium } = loadPlaywright();

const resultsFile = join(appDir, '..', 'docs', 'spikes', '02-multi-store.results.json');

const LOAD = { nodes: 50_000, rels: 100_000, batch: 10_000 };
const DURABLE_LOAD = { nodes: 10_000, rels: 20_000, batch: 5_000 };
const MIB = 1024 * 1024;
/** What a pack says it holds, as built: the counts change whenever an entry is added. */
const packManifest = (name) => JSON.parse(readFileSync(join(appDir, 'build', 'packs', name, 'manifest.json'), 'utf8'));

const results = { when: new Date().toISOString(), environment: {}, checks: [], timings: {}, memory: {}, load: {}, sizes: {}, notes: [] };
const round = (n, digits = 1) => Number(n.toFixed(digits));
const mib = (bytes) => round(bytes / MIB);

const check = createCheck(results.checks);

// ---- page helpers ----------------------------------------------------------

/** Call a method of the page's constellation. Arguments and results must be JSON. */
const rt = (page, method, ...args) =>
	page.evaluate(([m, a]) => globalThis.__wdm.constellation[m](...a), [method, args]);
const snapshot = (page) => rt(page, 'snapshot');
const store = async (page, name) => (await snapshot(page)).stores.find((s) => s.name === name);
const worker = async (page, id) => (await snapshot(page)).workers.find((w) => w.id === id);
const scalar = async (page, name, cypher) => Object.values((await rt(page, 'query', name, cypher)).rows[0])[0];
const memoryByWorker = async (page) => Object.fromEntries((await snapshot(page)).workers.map((w) => [w.id, mib(w.wasmBytes)]));
const storeTimings = ({ openMs, seed }) => ({
	openMs: round(openMs),
	seedFetchMs: seed && round(seed.fetchMs),
	seedLoadMs: seed && round(seed.loadMs)
});

async function open(context, search = '') {
	const page = await context.newPage();
	page.on('pageerror', (err) => results.notes.push(`page error: ${err.message}`));
	const start = performance.now();
	await page.goto(new URL('stores' + search, url).href);
	await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 60_000 });
	return { page, bootMs: performance.now() - start };
}

const storeRow = (page, name) => page.locator(`[data-testid=stores] tr[data-store="${name}"]`);
const workerRow = (page, id) => page.locator(`[data-testid=workers] tr[data-worker="${id}"]`);

/** Kill a worker from the UI and wait until the UI shows it replaced. */
async function killFromUi(page, id, how) {
	const restarts = Number(await workerRow(page, id).getAttribute('data-restarts'));
	await page.getByTestId('victim').selectOption(id);
	await page.getByTestId('failure').selectOption(how);
	const start = performance.now();
	await page.getByTestId('kill').click();
	await page.locator(`[data-testid=workers] tr[data-worker="${id}"][data-restarts="${restarts + 1}"][data-status="ready"]`).waitFor({ timeout: 30_000 });
	await page.getByTestId('notice').filter({ hasText: 'replaced' }).waitFor();
	return performance.now() - start;
}

// ---- sizes -----------------------------------------------------------------

function assetSizes() {
	const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
	const build = join(appDir, 'build');
	const files = walk(build);
	const measure = (file, brotli) => {
		const bytes = readFileSync(file);
		return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length, ...(brotli ? { brotli: brotliCompressSync(bytes).length } : {}) };
	};
	const sum = (list) => list.reduce((n, f) => n + statSync(f).size, 0);
	const geo = join(appDir, 'node_modules', '@johnymontana', 'spatially-relate', 'generated');
	return {
		servedWasm: Object.fromEntries(files.filter((f) => f.endsWith('.wasm')).map((f) => [relative(build, f), measure(f, true)])),
		javascriptBytes: sum(files.filter((f) => f.endsWith('.js'))),
		workerScriptBytes: sum(files.filter((f) => f.includes('/workers/') && f.endsWith('.js'))),
		packBytes: sum(files.filter((f) => f.includes('/packs/'))),
		buildBytes: sum(files),
		// Installed and pinned, but not loaded by the app yet.
		spatiallyRelateWasmNotYetServed: Object.fromEntries(
			readdirSync(geo).filter((f) => f.endsWith('.wasm')).map((f) => [f, measure(join(geo, f), false)])
		)
	};
}

// ---- the run ---------------------------------------------------------------

buildApp();
const server = await serveApp();
const { url } = server;
const browser = await chromium.launch();
const context = await browser.newContext();
results.environment = {
	chromium: browser.version(),
	headless: true,
	node: process.version,
	cpus: cpus().length,
	cpu: cpus()[0]?.model,
	platform: `${process.platform} ${process.arch}`,
	base: base || '/',
	engine: JSON.parse(readFileSync(join(appDir, 'node_modules', '@relate', 'relate-wasm', 'package.json'), 'utf8')).version
};

try {
	// Observe the boot messages before the browser clones them for each worker.
	await context.addInitScript(() => {
		const post = Worker.prototype.postMessage;
		const workers = new WeakSet();
		const modules = new WeakSet();
		const boots = { workers: 0, modules: 0 };
		globalThis.engineBoots = () => boots;
		Worker.prototype.postMessage = function (message, ...rest) {
			if (message?.op === 'boot' && message.args?.module instanceof WebAssembly.Module) {
				if (!workers.has(this)) boots.workers += 1;
				if (!modules.has(message.args.module)) boots.modules += 1;
				workers.add(this);
				modules.add(message.args.module);
			}
			return post.call(this, message, ...rest);
		};
	});
	let { page, bootMs } = await open(context);
	const cold = await snapshot(page);
	results.profiles = {
		default: '/stores opens coldBoot.stores.atlasNative and seeds knowledge. forkKnowledgeMs runs from the UI click to ready. All measurements use this profile except those listed below.',
		bundle: 'Fresh /stores?knowledge=bundle profile for bundleRoute, atlasBundle and bundle recovery. packRoute uses knowledge from the default profile.',
		fallback: 'Separate fresh /stores profile with a 404 for bundles/atlas-native.json. Only coldBoot.stores.atlas, fallbackNavigationToReadyMs, forkAtlasMs (in-page coordinator call) and afterFallbackBootAndForkMiB use this profile.'
	};
	results.timings.coldBoot = {
		navigationToReadyMs: round(bootMs),
		engineFetchAndCompileMs: round(cold.engineCompileMs),
		workerInitMs: Object.fromEntries(cold.workers.map((w) => [w.id, round(w.initMs)])),
		// Keep the original atlas key for the sample pack measured in its own profile below.
		stores: Object.fromEntries(cold.stores.map((s) => [s.name === 'atlas' ? 'atlasNative' : s.name, storeTimings(s)]))
	};

	await check('native-atlas', 'the default route opens the native atlas bundle alongside knowledge seeded from its pack', async () => {
		const atlas = cold.stores.find((s) => s.name === 'atlas');
		const knowledge = cold.stores.find((s) => s.name === 'knowledge');
		const built = JSON.parse(readFileSync(join(appDir, 'build', 'bundles', 'atlas-native.json'), 'utf8'));
		expect(atlas.status === 'ready' && atlas.kind === 'bundle-readonly' && atlas.source.type === 'bundle' && atlas.seed === null, JSON.stringify(atlas));
		expect(atlas.source.sha256 === built.sha256 && atlas.nodes === built.nodes && atlas.relationships === built.relationships, JSON.stringify(atlas));
		expect(knowledge.source.type === 'pack' && knowledge.seed?.sha256 === packManifest('knowledge').sha256, JSON.stringify(knowledge));
		return `${built.bundle} fetched, verified and opened in ${round(atlas.openMs)} ms with ${atlas.nodes} nodes and ${atlas.relationships} relationships`;
	});

	// (a) four stores, three workers
	await check('a', 'knowledge, atlas, workspace (OPFS) and one in-memory scenario fork are open at once across at least 3 workers', async () => {
		const start = performance.now();
		await page.getByTestId('fork').click();
		await storeRow(page, 'scenario-1').and(page.locator('[data-status=ready]')).waitFor({ timeout: 30_000 });
		results.timings.forkKnowledgeMs = round(performance.now() - start);
		const state = await snapshot(page);
		const ready = state.stores.filter((s) => s.status === 'ready');
		const names = ready.map((s) => s.name).sort();
		expect(['atlas', 'knowledge', 'scenario-1', 'workspace'].every((n) => names.includes(n)), `ready stores: ${names}`);
		const workers = new Set(ready.map((s) => s.worker));
		expect(workers.size >= 3, `workers: ${[...workers]}`);
		const boots = await page.evaluate(() => globalThis.engineBoots());
		expect(boots.workers >= workers.size && boots.modules === 1, `expected one shared module: ${JSON.stringify(boots)}`);
		const kinds = Object.fromEntries(ready.map((s) => [s.name, s.kind]));
		expect(kinds.workspace === 'opfs' && kinds['scenario-1'] === 'memory' && kinds.knowledge === 'bundle-readonly', JSON.stringify(kinds));
		const fork = ready.find((s) => s.name === 'scenario-1');
		const knowledge = ready.find((s) => s.name === 'knowledge');
		expect(fork.nodes === knowledge.nodes && fork.relationships === knowledge.relationships, 'fork does not match knowledge');
		results.memory.afterBootAndForkMiB = await memoryByWorker(page);
		return `${ready.length} stores ready in workers ${[...workers].join(', ')}; fork of knowledge has ${fork.nodes} nodes, ${fork.relationships} relationships`;
	});

	await check('a2', 'reference stores refuse writes, and the read path refuses a write on any store', async () => {
		const readOnly = await rt(page, 'execute', 'knowledge', 'CREATE (:X)').then(() => 'accepted', (e) => e.message);
		expect(/read-only/.test(readOnly), `execute on knowledge: ${readOnly}`);
		const viaQuery = await rt(page, 'query', 'workspace', 'CREATE (:X)').then(() => 'accepted', (e) => e.message);
		expect(/read access mode/i.test(viaQuery), `query with a write: ${viaQuery}`);
		return `coordinator: "${readOnly.split('\n')[0].slice(0, 80)}"; engine: "${viaQuery.split('\n')[0].slice(0, 80)}"`;
	});

	await check('a3', 'syntax, type and read access failures come back as engine errors', async () => {
		const failures = await page.evaluate(async () => {
			const c = globalThis.__wdm.constellation;
			const errors = [];
			for (const query of ['RETURN (', "RETURN abs('x')", 'CREATE (:X)']) {
				errors.push(await c.query('workspace', query).then(() => ({}), (e) => ({ kind: e.kind, message: e.message })));
			}
			return errors;
		});
		for (const [i, reason] of [/parse error/i, /type mismatch/i, /read access mode/i].entries()) {
			const { kind, message } = failures[i];
			expect(kind === 'engine' && reason.test(message), JSON.stringify(failures[i]));
		}
	});

	// (b) read here, write there
	await check('b', 'transfer knowledge → workspace moves rows and the counts match', async () => {
		const before = await rt(page, 'version', 'workspace');
		await page.getByTestId('copy').click();
		await page.getByTestId('notice').filter({ hasText: 'Copied' }).waitFor();
		const source = await scalar(page, 'knowledge', 'MATCH (s:Scenario) RETURN count(s) AS n');
		const target = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(source === target && source > 0, `knowledge has ${source}, workspace has ${target}`);
		const shared = await rt(page, 'query', 'workspace', 'MATCH (s:ScenarioRef) RETURN s.key AS key ORDER BY key');
		const keys = await rt(page, 'query', 'knowledge', 'MATCH (s:Scenario) RETURN s.key AS key ORDER BY key');
		expect(JSON.stringify(shared.rows) === JSON.stringify(keys.rows), 'keys differ between stores');
		const after = await rt(page, 'version', 'workspace');
		const bookmark = (await store(page, 'workspace')).bookmark;
		expect(after !== before && /^relate:\d+$/.test(bookmark), `version ${before} → ${after}, bookmark ${bookmark}`);
		// Run it again: MERGE on the shared key keeps the copy idempotent.
		await rt(page, 'transfer', {
			from: 'knowledge',
			read: 'MATCH (s:Scenario) RETURN s.key AS key, s.name AS name ORDER BY key SKIP $skip LIMIT $limit',
			to: 'workspace',
			write: 'UNWIND $rows AS row MERGE (s:ScenarioRef {key: row.key}) SET s.name = row.name',
			chunkSize: 5,
			pageSize: 5
		});
		const again = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(again === source, `after a second, paged transfer: ${again}`);
		return `${source} rows in both stores; workspace bookmark ${bookmark}; version stamp ${before} → ${after}`;
	});

	await check('b2', 'a failed transfer rolls the target back', async () => {
		const outcome = await rt(page, 'transfer', {
			from: 'knowledge',
			read: 'MATCH (m:Model) RETURN m.key AS key ORDER BY key',
			to: 'workspace',
			// The second chunk fails: 1/0 on the last row.
			write: 'UNWIND $rows AS row CREATE (:Broken {key: row.key, x: CASE row.key WHEN "world3" THEN 1/0 ELSE 1 END})',
			chunkSize: 2
		}).then(() => 'succeeded', (e) => e.message);
		expect(outcome !== 'succeeded', 'transfer should have failed');
		const left = await scalar(page, 'workspace', 'MATCH (b:Broken) RETURN count(b) AS n');
		expect(left === 0, `${left} rows survived the rollback`);
		const usable = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(usable > 0, 'workspace unusable after rollback');
		return `engine error "${outcome.split('\n')[0].slice(0, 70)}"; 0 partial rows; store still usable`;
	});

	await check('ui', 'the Cypher console shows rows, and shows an engine error as a message', async () => {
		await page.getByTestId('console-store').selectOption('atlas');
		await page.getByTestId('cypher').fill('MATCH (r:Region)-[:IN_GROUP]->(g) RETURN g.name AS grp, count(r) AS regions ORDER BY regions DESC');
		await page.getByTestId('run').click();
		await page.getByTestId('result').waitFor();
		const rows = await page.locator('[data-testid=result] tbody tr').count();
		expect(rows > 5, `${rows} result rows`);
		await page.getByTestId('cypher').fill('MATCH (r:Region RETURN r');
		await page.getByTestId('run').click();
		const message = await page.getByTestId('query-error').textContent();
		expect(/syntax error/i.test(message), message);
		await page.getByTestId('cypher').fill('RETURN 9007199254740993 AS n');
		await page.getByTestId('run').click();
		const big = await page.locator('[data-testid=result] tbody td').textContent();
		expect(big === '9007199254740993', `64-bit integer shown as ${big}`);
		return `${rows} rows rendered; error shown: "${message.split('\n')[0]}"; 64-bit integer shown as ${big}`;
	});

	// (c) OPFS durability
	await check('c', 'workspace data survives a page reload', async () => {
		const before = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		await page.close();
		({ page, bootMs } = await open(context));
		const reopened = await store(page, 'workspace');
		const after = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(after === before && after > 0, `before ${before}, after ${after}`);
		const warm = await snapshot(page);
		results.timings.warmBoot = {
			navigationToReadyMs: round(bootMs),
			engineFetchAndCompileMs: round(warm.engineCompileMs),
			workspaceReopenMs: round(reopened.openMs)
		};
		return `${after} rows before and after; warm boot ${round(bootMs)} ms, OPFS reopen ${round(reopened.openMs)} ms`;
	});

	// (d) failure detection and recovery
	await check('d1', 'an uncaught worker error is detected; the OPFS store comes back from disk; the UI reports it', async () => {
		const ms = await killFromUi(page, 'workspace', 'crash');
		results.timings.recoverWorkspaceCrashMs = round(ms);
		const row = await storeRow(page, 'workspace').textContent();
		expect(/ready/.test(row) && /Recovered: reopened from disk/.test(row), `store row: ${row}`);
		const failure = await workerRow(page, 'workspace').textContent();
		expect(/simulated engine crash/.test(failure), `worker row: ${failure}`);
		const log = await page.getByTestId('log').textContent();
		expect(/worker "workspace" failed/.test(log) && /replaced/.test(log), 'log does not report the failure');
		const after = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(after > 0, 'data lost');
		return `recovered in ${round(ms)} ms; ${after} rows intact; UI: "${row.replace(/\s+/g, ' ').trim().slice(0, 110)}"`;
	});

	await check('d2', 'a WebAssembly trap is detected (isWasmTrap); reference stores are opened again', async () => {
		const ms = await killFromUi(page, 'reference', 'trap');
		results.timings.recoverReferenceTrapMs = round(ms);
		const knowledge = await store(page, 'knowledge');
		const atlas = await store(page, 'atlas');
		expect(knowledge.status === 'ready' && atlas.status === 'ready', `${knowledge.status}, ${atlas.status}`);
		expect(knowledge.nodes === packManifest('knowledge').nodes && atlas.nodes === 72, `${knowledge.nodes}, ${atlas.nodes}`);
		expect(knowledge.epoch === 2, `epoch ${knowledge.epoch}`);
		const failure = (await worker(page, 'reference')).lastFailure;
		expect(/unreachable/i.test(failure), failure);
		return `recovered in ${round(ms)} ms; failure "${failure}"; knowledge and atlas reopened (epoch ${knowledge.epoch})`;
	});

	await check('d3', 'a hung worker is detected by the call watchdog; its in-memory fork is reported lost', async () => {
		await page.getByTestId('fork').click();
		await storeRow(page, 'scenario-1').and(page.locator('[data-status=ready]')).waitFor({ timeout: 30_000 });
		const ms = await killFromUi(page, 'scenarios', 'hang');
		results.timings.recoverScenariosHangMs = round(ms);
		const row = await storeRow(page, 'scenario-1').textContent();
		expect(/lost/.test(row), `store row: ${row}`);
		const refused = await rt(page, 'query', 'scenario-1', 'RETURN 1').then(() => 'answered', (e) => e.message);
		expect(/lost/.test(refused), refused);
		await rt(page, 'removeStore', 'scenario-1');
		return `detected and replaced in ${round(ms)} ms (3000 ms of that is the watchdog); UI: "${row.replace(/\s+/g, ' ').trim().slice(0, 100)}"`;
	});

	await check('d4', 'the engine ends a runaway statement itself and the store stays usable', async () => {
		const start = performance.now();
		const { kind, message: outcome } = await page.evaluate(() =>
			globalThis.__wdm.constellation.query('atlas', 'UNWIND range(1, 2000000000) AS i RETURN sum(i) AS s', undefined, { timeoutMs: 500 }).then(
				() => ({ message: 'finished' }),
				(e) => ({ kind: e.kind, message: e.message })
			)
		);
		const ms = performance.now() - start;
		expect(kind === 'engine', `a timeout returned ${kind}: ${outcome}`);
		expect(/timed out/i.test(outcome), outcome);
		expect((await scalar(page, 'atlas', 'MATCH (r:Region) RETURN count(r) AS n')) === 58, 'atlas unusable after timeout');
		expect((await worker(page, 'reference')).restarts === 1, 'worker was restarted for a statement timeout');
		return `"${outcome.split('\n')[0]}" after ${round(ms)} ms; no worker restart; no cross-origin isolation needed`;
	});

	// (e) one owner per durable store across tabs
	await check('e', 'a second tab sees workspace as owned by another tab, can take it over, and gives it back when closed', async () => {
		const second = await open(context);
		const b = second.page;
		const row = await storeRow(b, 'workspace').textContent();
		expect(/owned by another tab/.test(row), `second tab: ${row}`);
		expect((await store(b, 'knowledge')).status === 'ready', 'second tab has no knowledge store');
		const refused = await rt(b, 'query', 'workspace', 'RETURN 1').then(() => 'answered', (e) => e.message);
		expect(/owned-elsewhere/.test(refused), refused);

		let start = performance.now();
		await storeRow(b, 'workspace').getByRole('button', { name: 'Take over here' }).click();
		await storeRow(b, 'workspace').and(b.locator('[data-status=ready]')).waitFor({ timeout: 30_000 });
		results.timings.handoverMs = round(performance.now() - start);
		await storeRow(page, 'workspace').and(page.locator('[data-status=owned-elsewhere]')).waitFor();
		const inB = await scalar(b, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(inB > 0, 'second tab sees no data after takeover');

		start = performance.now();
		await b.close();
		await storeRow(page, 'workspace').and(page.locator('[data-status=ready]')).waitFor({ timeout: 30_000 });
		results.timings.reclaimAfterTabCloseMs = round(performance.now() - start);
		const back = await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n');
		expect(back === inB, `first tab sees ${back}, second saw ${inB}`);
		return `second tab: "owned by another tab"; handover ${results.timings.handoverMs} ms; first tab reclaimed in ${results.timings.reclaimAfterTabCloseMs} ms; ${back} rows throughout`;
	});

	// ---- engine behaviour the research left unverified -------------------------

	await check('x1', 'two OPFS stores open at once in one worker, and both reopen after the worker is replaced', async () => {
		const load = await page.evaluate(async ({ nodes, rels, batch }) => {
			const c = globalThis.__wdm.constellation;
			const added = await c.addStore({ name: 'durable-b', kind: 'opfs', worker: 'workspace' });
			if (added.status !== 'ready') throw new Error(`durable-b: ${added.status} ${added.detail}`);
			await c.execute('durable-b', 'CREATE CONSTRAINT IF NOT EXISTS FOR (n:Cell) REQUIRE n.key IS UNIQUE');
			let mark = performance.now();
			for (let i = 0; i < nodes; i += batch) {
				const rows = Array.from({ length: Math.min(batch, nodes - i) }, (_, j) => ({ key: i + j, name: `cell-${i + j}`, value: (i + j) * 0.5, band: (i + j) % 90 }));
				await c.execute('durable-b', 'UNWIND $rows AS row CREATE (n:Cell) SET n = row', { rows });
			}
			const nodeMs = performance.now() - mark;
			mark = performance.now();
			for (let i = 0; i < rels; i += batch) {
				const rows = Array.from({ length: Math.min(batch, rels - i) }, (_, j) => ({ a: (i + j) % nodes, b: ((i + j) * 7 + 1) % nodes, w: (i + j) % 13 }));
				await c.execute('durable-b', 'UNWIND $rows AS row MATCH (a:Cell {key: row.a}) MATCH (b:Cell {key: row.b}) CREATE (a)-[:LINK {w: row.w}]->(b)', { rows });
			}
			return { nodeMs, relMs: performance.now() - mark, stats: await c.stats('durable-b') };
		}, DURABLE_LOAD);
		expect(load.stats.nodes >= DURABLE_LOAD.nodes, JSON.stringify(load.stats));
		expect((await scalar(page, 'workspace', 'MATCH (s:ScenarioRef) RETURN count(s) AS n')) > 0, 'workspace disturbed');
		const memoryMiB = mib((await worker(page, 'workspace')).wasmBytes);
		const start = performance.now();
		await rt(page, 'restartWorker', 'workspace', 'spike: reopen both OPFS stores');
		const restartMs = performance.now() - start;
		const b = await store(page, 'durable-b');
		const w = await store(page, 'workspace');
		expect(b.status === 'ready' && w.status === 'ready', `${b.status}, ${w.status}`);
		expect(b.nodes === load.stats.nodes && b.relationships === load.stats.relationships, 'durable-b changed across the restart');
		results.load.opfs = {
			nodes: load.stats.nodes,
			relationships: load.stats.relationships,
			batch: DURABLE_LOAD.batch,
			nodesPerSecond: Math.round(DURABLE_LOAD.nodes / (load.nodeMs / 1000)),
			relationshipsPerSecond: Math.round(DURABLE_LOAD.rels / (load.relMs / 1000)),
			workerMemoryMiB: memoryMiB,
			reopenAfterKillMs: round(b.openMs),
			restartBothStoresMs: round(restartMs),
			memoryAfterReopenMiB: mib((await worker(page, 'workspace')).wasmBytes)
		};
		// That reopen followed a kill, so it replayed the log. Close cleanly
		// (which checkpoints) and reopen to time the ordinary path too.
		await rt(page, 'removeStore', 'durable-b');
		const clean = await rt(page, 'addStore', { name: 'durable-b', kind: 'opfs', worker: 'workspace' });
		expect(clean.status === 'ready' && clean.nodes === load.stats.nodes, `clean reopen: ${clean.status}, ${clean.nodes} nodes`);
		results.load.opfs.reopenAfterCleanCloseMs = round(clean.openMs);
		await rt(page, 'removeStore', 'durable-b');
		return `10k nodes + 20k relationships in OPFS at ${results.load.opfs.nodesPerSecond} nodes/s, ${results.load.opfs.relationshipsPerSecond} rels/s; reopened in ${results.load.opfs.reopenAfterKillMs} ms after a kill, ${results.load.opfs.reopenAfterCleanCloseMs} ms after a clean close`;
	});

	await check('x2', 'the ontology preview works in a browser worker: get, set, get', async () => {
		const { spatialOntology } = await import(pathToFileURL(join(appDir, 'node_modules', '@johnymontana', 'spatially-relate', 'ontology', 'index.js')).href);
		const doc = JSON.stringify(spatialOntology('all'));
		const out = await page.evaluate(async (doc) => {
			const c = globalThis.__wdm.constellation;
			await c.addStore({ name: 'onto', kind: 'memory', worker: 'scenarios', preview: 'ontology' });
			const before = (await c.query('onto', "CALL db.ontology.get('json')")).rows[0].ontology;
			const set = await c.execute('onto', 'CALL db.ontology.set($doc)', { doc }).then(() => 'ok', (e) => e.message);
			const after = (await c.query('onto', "CALL db.ontology.get('json')")).rows[0].ontology;
			await c.removeStore('onto');
			return { before, set, afterLength: after ? after.length : 0 };
		}, doc);
		expect(out.before === null, `fresh store ontology: ${out.before}`);
		expect(out.set === 'ok' && out.afterLength > 0, `set: ${out.set}; stored ${out.afterLength} chars`);
		return `get → null; set (${doc.length} chars) → ok; get → ${out.afterLength} chars`;
	});

	await check('x3', 'a statement that tries to build a huge value is refused by the engine without inflating the worker', async () => {
		const out = await page.evaluate(async () => {
			const c = globalThis.__wdm.constellation;
			await c.addStore({ name: 'greedy', kind: 'memory', worker: 'greedy' });
			const memory = () => c.snapshot().workers.find((w) => w.id === 'greedy').wasmBytes;
			const before = memory();
			const outcome = await c
				.query('greedy', 'UNWIND range(1, 400000000) AS i WITH collect(i) AS xs RETURN size(xs) AS n')
				.then(() => 'finished', (e) => `${e.kind}: ${e.message}`);
			const usable = (await c.query('greedy', 'RETURN 1 AS n')).rows[0].n === 1;
			const after = memory();
			await c.removeStore('greedy');
			return { before, after, outcome, usable };
		});
		expect(/^engine: .*single value of 64 MB/.test(out.outcome), out.outcome);
		expect(out.usable, 'store unusable after the refusal');
		results.memory.afterRefusedHugeValueMiB = { before: mib(out.before), after: mib(out.after) };
		expect(out.after < 200 * MIB, `worker grew to ${mib(out.after)} MiB`);
		return `refused at the runtime's 64 MiB limit; worker ${mib(out.before)} → ${mib(out.after)} MiB (531 MiB at the engine's default 256 MB limit, measured separately)`;
	});

	// ---- load test -------------------------------------------------------------

	await check('load', `${LOAD.nodes} nodes + ${LOAD.rels} relationships into an in-memory store, through the runtime`, async () => {
		const out = await page.evaluate(async ({ nodes, rels, batch }) => {
			const c = globalThis.__wdm.constellation;
			const memory = () => c.snapshot().workers.find((w) => w.id === 'load').wasmBytes;
			const median = async (cypher, params) => {
				const times = [];
				for (let i = 0; i < 7; i += 1) {
					const start = performance.now();
					const r = await c.query('load', cypher, params);
					times.push({ roundTrip: performance.now() - start, engine: r.elapsedMs });
				}
				times.sort((a, b) => a.roundTrip - b.roundTrip);
				return times[3];
			};
			// Its own worker, so the memory figure is this store's alone.
			await c.addStore({ name: 'load', kind: 'memory', worker: 'load' });
			const base = memory();
			await c.execute('load', 'CREATE CONSTRAINT FOR (n:Cell) REQUIRE n.key IS UNIQUE');
			let mark = performance.now();
			for (let i = 0; i < nodes; i += batch) {
				const rows = Array.from({ length: Math.min(batch, nodes - i) }, (_, j) => ({ key: i + j, name: `cell-${i + j}`, value: (i + j) * 0.5, band: (i + j) % 90 }));
				await c.execute('load', 'UNWIND $rows AS row CREATE (n:Cell) SET n = row', { rows });
			}
			const nodeMs = performance.now() - mark;
			const afterNodes = memory();
			mark = performance.now();
			for (let i = 0; i < rels; i += batch) {
				const rows = Array.from({ length: Math.min(batch, rels - i) }, (_, j) => ({ a: (i + j) % nodes, b: ((i + j) * 7 + 1) % nodes, w: (i + j) % 13 }));
				await c.execute('load', 'UNWIND $rows AS row MATCH (a:Cell {key: row.a}) MATCH (b:Cell {key: row.b}) CREATE (a)-[:LINK {w: row.w}]->(b)', { rows });
			}
			const relMs = performance.now() - mark;
			const afterRels = memory();
			const stats = await c.stats('load');

			const queries = {
				avgOverAllNodes: await median('MATCH (n:Cell) RETURN avg(n.value) AS v'),
				groupByBand: await median('MATCH (n:Cell) RETURN n.band AS band, count(*) AS n, avg(n.value) AS v'),
				keyLookup: await median('MATCH (n:Cell {key: $key}) RETURN n.name AS name', { key: 31337 }),
				threeHopExpand: await median('MATCH (n:Cell {key: 0})-[:LINK*3]->(m) RETURN count(m) AS n'),
				return10kRows: await median('MATCH (n:Cell) RETURN n.key AS key, n.value AS value LIMIT 10000')
			};

			// Fork it: a dump-and-load copy through the page into another worker.
			mark = performance.now();
			const fork = await c.fork('load', 'load-fork');
			const forkMs = performance.now() - mark;
			const forkWorkerBytes = c.snapshot().workers.find((w) => w.id === fork.worker).wasmBytes;
			await c.removeStore('load-fork');

			// Memory is never returned: delete everything, close the handle, look again.
			mark = performance.now();
			for (;;) {
				const r = await c.execute('load', 'MATCH (n:Cell) WITH n LIMIT 10000 DETACH DELETE n RETURN count(*) AS n');
				if (r.rows[0].n === 0) break;
			}
			const deleteMs = performance.now() - mark;
			const afterDelete = memory();
			await c.removeStore('load');
			await c.addStore({ name: 'probe', kind: 'memory', worker: 'load' });
			const afterFree = memory();
			await c.removeStore('probe');
			mark = performance.now();
			await c.restartWorker('load', 'spike: recycle to return memory');
			const recycleMs = performance.now() - mark;
			const afterRecycle = memory();
			return { base, afterNodes, afterRels, afterDelete, afterFree, afterRecycle, nodeMs, relMs, stats, queries, forkMs, forkNodes: fork.nodes, forkRels: fork.relationships, forkWorkerBytes, deleteMs, recycleMs };
		}, LOAD);
		expect(out.stats.nodes === LOAD.nodes && out.stats.relationships === LOAD.rels, JSON.stringify(out.stats));
		expect(out.forkNodes === LOAD.nodes && out.forkRels === LOAD.rels, `fork: ${out.forkNodes} nodes, ${out.forkRels} relationships`);
		const q = (t) => ({ roundTripMs: round(t.roundTrip, 2), engineMs: round(t.engine, 2) });
		results.load.memory = {
			nodes: LOAD.nodes,
			relationships: LOAD.rels,
			batch: LOAD.batch,
			nodesPerSecond: Math.round(LOAD.nodes / (out.nodeMs / 1000)),
			relationshipsPerSecond: Math.round(LOAD.rels / (out.relMs / 1000)),
			nodeLoadMs: round(out.nodeMs),
			relationshipLoadMs: round(out.relMs),
			wasmMiB: {
				emptyStore: mib(out.base),
				afterNodes: mib(out.afterNodes),
				afterRelationships: mib(out.afterRels),
				afterDeletingEverything: mib(out.afterDelete),
				afterFreeingTheHandle: mib(out.afterFree),
				afterRecyclingTheWorker: mib(out.afterRecycle)
			},
			queries: Object.fromEntries(Object.entries(out.queries).map(([name, t]) => [name, q(t)])),
			forkByDumpAndLoad: { ms: round(out.forkMs), rowsPerSecond: Math.round((LOAD.nodes + LOAD.rels) / (out.forkMs / 1000)), targetWorkerMiB: mib(out.forkWorkerBytes) },
			deleteEverythingMs: round(out.deleteMs),
			recycleWorkerMs: round(out.recycleMs)
		};
		expect(out.afterFree >= out.afterRels, 'memory shrank after free');
		expect(out.afterRecycle < out.afterRels / 2, 'recycling the worker did not return memory');
		const m = results.load.memory;
		return `${m.nodesPerSecond} nodes/s, ${m.relationshipsPerSecond} rels/s; ${m.wasmMiB.afterRelationships} MiB loaded, ${m.wasmMiB.afterFreeingTheHandle} MiB after delete+free, ${m.wasmMiB.afterRecyclingTheWorker} MiB after recycling the worker`;
	});

	results.memory.atEndMiB = await memoryByWorker(page);

	// ---- Spike 4: the knowledge store from a prebuilt bundle -------------------

	await check('s4', 'knowledge opens read-only from a prebuilt .rl bundle (built by pipeline/build_bundle.py) and answers a query', async () => {
		// A fresh context, so this is a cold start like the pack route's above.
		const fresh = await browser.newContext();
		try {
			const { page: p, bootMs: ms } = await open(fresh, '?knowledge=bundle');
			const k = await store(p, 'knowledge');
			expect(k.status === 'ready' && k.source.type === 'bundle' && k.seed === null, `${k.status} ${JSON.stringify(k.source)}`);
			const built = packManifest('knowledge');
			expect(k.nodes === built.nodes && k.relationships === built.relationships, `${k.nodes} nodes, ${k.relationships} relationships`);
			const rows = (await rt(p, 'query', 'knowledge', 'MATCH (s:Scenario)-[:IN_SET]->(:ScenarioSet {key: "cmip7-scenariomip"}) RETURN s.code AS code ORDER BY code')).rows;
			expect(rows.map((r) => r.code).join(',') === 'H,HL,L,LN,M,ML,VL', JSON.stringify(rows));
			const constraints = await scalar(p, 'knowledge', 'SHOW CONSTRAINTS YIELD name RETURN count(*) AS n');
			expect(constraints === built.parts.filter((part) => part.kind === 'node').length, `${constraints} constraints came with the bundle`);
			// The plan's exit test for this spike: a region query against a bundle.
			const atlasBundle = await rt(p, 'addStore', {
				name: 'atlas-bundle',
				kind: 'bundle-readonly',
				worker: 'reference',
				source: { type: 'bundle', url: `${base}/bundles/atlas.rl`, sha256: JSON.parse(readFileSync(join(appDir, 'build', 'bundles', 'atlas.json'), 'utf8')).sha256 }
			});
			expect(atlasBundle.status === 'ready' && atlasBundle.nodes === 72, `atlas bundle: ${atlasBundle.status} ${atlasBundle.detail}`);
			const region = (await rt(p, 'query', 'atlas-bundle', 'MATCH (r:Region {key: "MED"})-[:IN_GROUP]->(g:RegionGroup) RETURN r.name AS region, g.name AS grp, r.surface AS surface')).rows[0];
			expect(region.region === 'Mediterranean' && region.grp === 'Europe-Africa', JSON.stringify(region));
			const recoverMs = await killFromUi(p, 'reference', 'trap');
			const again = await store(p, 'knowledge');
			expect(again.status === 'ready' && /reopened from its bundle/.test(again.detail), `${again.status}: ${again.detail}`);
			const bundle = readFileSync(join(appDir, 'build', 'bundles', 'knowledge.rl'));
			const pack = results.timings.coldBoot.stores.knowledge;
			results.bundle = {
				bytes: bundle.length,
				gzipBytes: gzipSync(bundle, { level: 9 }).length,
				packBytes: JSON.parse(readFileSync(join(appDir, 'build', 'packs', 'knowledge', 'manifest.json'), 'utf8')).bytes,
				bundleRoute: { fetchVerifyAndOpenMs: round(k.openMs), navigationToReadyMs: round(ms) },
				packRoute: { openMs: pack.openMs, fetchAndVerifyMs: pack.seedFetchMs, loadMs: pack.seedLoadMs, totalMs: round(pack.openMs + pack.seedFetchMs + pack.seedLoadMs) },
				atlasBundle: { bytes: statSync(join(appDir, 'build', 'bundles', 'atlas.rl')).size, fetchVerifyAndOpenMs: round(atlasBundle.openMs), regionQuery: region },
				recoverFromBundleMs: round(recoverMs),
				reopenAfterRecoveryMs: round(again.openMs)
			};
			return `bundle ${bundle.length} bytes: fetched, verified and opened in ${round(k.openMs)} ms, against ${results.bundle.packRoute.totalMs} ms to open and seed from the pack; 7 CMIP7 markers returned; ${constraints} constraints present`;
		} finally {
			await fresh.close();
		}
	});

	await check('fallback-atlas', 'without the native build report, Stores seeds the atlas sample pack and the coordinator can fork it', async () => {
		const fresh = await browser.newContext();
		try {
			let requested = false;
			await fresh.route('**/bundles/atlas-native.json', (route) => {
				requested = true;
				return route.fulfill({ status: 404, body: 'Not found' });
			});
			const { page: p, bootMs: ms } = await open(fresh);
			expect(requested, 'the page did not request the native atlas report');
			const atlas = await store(p, 'atlas');
			const built = packManifest('atlas');
			expect(atlas.status === 'ready' && atlas.kind === 'bundle-readonly' && atlas.source.type === 'pack', JSON.stringify(atlas));
			expect(atlas.seed?.sha256 === built.sha256 && atlas.placeholder === built.placeholder, JSON.stringify(atlas));
			expect(atlas.nodes === built.nodes && atlas.relationships === built.relationships, JSON.stringify(atlas));
			results.timings.fallbackNavigationToReadyMs = round(ms);
			results.timings.coldBoot.stores.atlas = { profile: 'fallback', ...storeTimings(atlas) };

			// The button always forks knowledge. Time the runtime's atlas fork directly.
			const { fork, forkMs } = await p.evaluate(async () => {
				const start = performance.now();
				const fork = await globalThis.__wdm.constellation.fork('atlas');
				return { fork, forkMs: performance.now() - start };
			});
			expect(fork.status === 'ready' && fork.kind === 'memory' && fork.worker !== atlas.worker && fork.source.from === 'atlas', JSON.stringify(fork));
			expect(fork.nodes === atlas.nodes && fork.relationships === atlas.relationships && fork.placeholder === atlas.placeholder, JSON.stringify(fork));
			results.timings.forkAtlasMs = round(forkMs);
			results.memory.afterFallbackBootAndForkMiB = await memoryByWorker(p);
			for (const name of [atlas.name, fork.name]) {
				const group = await scalar(p, name, 'MATCH (:Region {key: "MED"})-[:IN_GROUP]->(g:RegionGroup) RETURN g.name AS grp');
				expect(group === 'Europe-Africa', `${name}: MED belongs to ${group}`);
			}
			return `sample atlas and fork each have ${atlas.nodes} nodes and ${atlas.relationships} relationships. Forked into ${fork.worker} in ${round(forkMs)} ms`;
		} finally {
			await fresh.close();
		}
	});

	// (f) what was recorded
	await check('f', 'wasm memory per worker, open and seed timings and wasm asset sizes are recorded', async () => {
		results.sizes = assetSizes();
		// The climate models' modules are served too; the engine must be there once, not twice.
		const wasm = Object.entries(results.sizes.servedWasm).filter(([f]) => /(^|\/)relate_bg[^/]*\.wasm$/.test(f));
		expect(wasm.length === 1, `expected exactly one served engine .wasm, found ${wasm.map(([f]) => f)}`);
		expect(results.timings.coldBoot && results.memory.afterBootAndForkMiB && results.load.memory, 'missing measurements');
		const [file, size] = wasm[0];
		return `${file}: ${mib(size.raw)} MiB raw, ${mib(size.gzip)} MiB gzip, ${mib(size.brotli)} MiB brotli; whole build ${mib(results.sizes.buildBytes)} MiB`;
	});
} finally {
	await browser.close();
	await server.stop();
}

mkdirSync(dirname(resultsFile), { recursive: true });
writeFileSync(resultsFile, JSON.stringify(results, null, '\t') + '\n');
console.log(`\n${JSON.stringify({ timings: results.timings, memory: results.memory, load: results.load, bundle: results.bundle }, null, 2)}`);
const failed = results.checks.filter((c) => !c.pass);
console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed. Results: ${relative(process.cwd(), resultsFile)}`);
process.exit(failed.length === 0 ? 0 : 1);
