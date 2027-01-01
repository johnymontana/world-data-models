// The local library in a real browser: private storage, a worker that is really
// stopped, and two tabs. No page imports anything yet, so the module is bundled
// here and mounted on a page that opens no store. It starts the store host of
// the build. The rules and the Cypher are tested in src/lib/library/library.test.ts.
// The papers and every number in them are invented.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

const QUIET_PAGE = 'observations';
const ENTRIES = /knowledge-entries\//;
const PROVENANCE = ['source_id', 'imported_at', 'provider', 'model', 'tool_version', 'evidence_basis', 'text_sha256', 'check_result', 'user_confirmed', 'entry_json'];

async function bundle(appDir, base) {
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

const paper = (id, more = {}) => ({
	format: 1, type: 'Source', id, kind: 'preprint', title: `Invented paper ${id}`, authors: ['A. Author'], year: 2024, doi: `10.1234/${id}`, peer_reviewed: 'no', licence: 'CC-BY-4.0', open_access: 'open', as_of: '2024-05-01', ...more
});
const claim = (id, source, more = {}) => ({
	format: 1, type: 'Claim', id, statement: `Invented statement ${id}.`, basis: 'single-study', quantity: { value: 1.75, ranges: [{ low: 1.5, high: 2, meaning: 'likely range' }], unit: 'K' }, status: 'current', as_of: '2024', verification: 'to-verify',
	supported_by: [{ source, locator: { section: 'Abstract' }, evidence_basis: 'abstract' }], about: ['transient-climate-response'], ...more
});
const concept = (id) => ({ format: 1, type: 'Concept', id, name: `Concept ${id}` });
const provenance = (source_id) => ({
	source_id, imported_at: '2026-12-31T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: true
});
const FIRST = [[paper('e2e-first'), claim('e2e-first-tcr', 'e2e-first', { about: ['e2e-term', 'transient-climate-response'], contrasts_with: ['ar6-tcr'] }), concept('e2e-term')], provenance('e2e-first')];
const SECOND = [[paper('e2e-second'), claim('e2e-second-tcr', 'e2e-second', { about: ['e2e-term'], supports: ['e2e-first-tcr'] })], provenance('e2e-second')];

/** Call a method of the library in the page; an error comes back as `{ error }`. */
const call = (page, method, ...args) =>
	page.evaluate(([m, a]) => globalThis.__library.library[m](...a).then((value) => ({ value }), (err) => ({ error: err.message, name: err.name })), [method, args]);

/** Everything in the library, in an order of its own. */
const dump = (page) =>
	page.evaluate(async () => {
		const c = globalThis.__library.constellation;
		const nodes = await c.query('library', 'MATCH (n) RETURN labels(n) AS labels, properties(n) AS p ORDER BY n.key');
		const links = await c.query('library', 'MATCH (a)-[r]->(b) RETURN a.key AS a, type(r) AS type, b.key AS b, properties(r) AS p ORDER BY a, type, b');
		const sorted = (p) => Object.fromEntries(Object.entries(p).sort(([x], [y]) => (x < y ? -1 : 1)));
		return { nodes: nodes.rows.map((row) => ({ ...row, p: sorted(row.p) })), links: links.rows.map((row) => ({ ...row, p: sorted(row.p) })) };
	});

/** Names of the directories in which the engine keeps its stores. */
const storesOnDisk = (page) =>
	page.evaluate(async () => {
		const names = async (directory) => {
			const out = [];
			for await (const [name] of directory.entries()) out.push(name);
			return out.sort();
		};
		const root = await navigator.storage.getDirectory();
		const top = await names(root);
		return top.includes('relate') ? names(await root.getDirectoryHandle('relate')) : top;
	});

export default async ({ appDir, base, check, expect, open, newContext }) => {
	const code = await bundle(appDir, base);
	const mount = async (page) => {
		await page.getByRole('heading', { level: 1 }).waitFor();
		await page.addScriptTag({ content: code });
		return page;
	};
	const same = (got, want, what) => expect(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got).slice(0, 600)}, expected ${JSON.stringify(want).slice(0, 600)}`);

	await check('library-not-created', 'opening every page creates no library, and none requests the reference entries', async () => {
		const context = await newContext();
		const asked = [];
		context.on('request', (request) => ENTRIES.test(request.url()) && asked.push(request.url()));
		const page = await open('', { context });
		const links = page.getByRole('navigation', { name: 'Pages' }).getByRole('link');
		await links.first().waitFor();
		const pages = await links.evaluateAll((all) => all.map((a) => a.href));
		for (const href of pages) {
			await page.goto(href);
			await page.getByRole('heading', { level: 1 }).waitFor();
			await page.waitForLoadState('networkidle');
			if (await page.getByTestId('boot-status').count()) await page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 60_000 });
			const stores = await storesOnDisk(page);
			expect(!stores.includes('wdm-library'), `${href} made ${stores}`);
		}
		const stores = await storesOnDisk(page);
		// The Stores page did run: its own durable store is there.
		expect(stores.includes('wdm-workspace'), `stores on disk: ${stores}`);
		// Asking whether there is a library, and listing it, makes none either.
		await page.goto(new URL(QUIET_PAGE, pages.find((href) => href.endsWith('/')) ?? page.url()).href);
		await mount(page);
		same((await call(page, 'list')).value, { imports: [], exists: false, available: true, reason: '' }, 'list');
		await page.evaluate(() => globalThis.__library.openStore('library'));
		expect(!(await storesOnDisk(page)).includes('wdm-library'), 'opening it made one');
		expect(asked.length === 0, `requested: ${asked}`);
		return `${pages.length} pages; on disk: ${stores}`;
	});

	const context = await newContext();
	let page = await mount(await open(QUIET_PAGE, { context }));
	const others = () =>
		page.evaluate(async () => {
			const { constellation: c, openStore, runs } = globalThis.__library;
			await openStore('knowledge');
			const { nodes, relationships } = await c.stats('knowledge');
			const list = await runs.list();
			return { nodes, relationships, bookmark: c.snapshot().stores.find((s) => s.name === 'knowledge').bookmark, available: list.available, runs: list.runs };
		});

	await check('library-tampered-reference', 'with a changed byte in the reference entries an import is refused and nothing is created', async () => {
		const other = await newContext();
		await other.route(/knowledge-entries\/entries\.json$/, async (route) => {
			const response = await route.fetch();
			const text = await response.text();
			await route.fulfill({ response, body: text.replace(/"value":(\d)/, (_, digit) => `"value":${(Number(digit) + 1) % 10}`) });
		});
		const p = await mount(await open(QUIET_PAGE, { context: other }));
		const refused = await call(p, 'import', ...FIRST);
		expect(/does not match the checksum/.test(refused.error), JSON.stringify(refused));
		same(await storesOnDisk(p), [], 'stores on disk');
		return refused.error;
	});

	let before;
	await check('library-reload', 'an import is there after a reload: the same nodes, relationships and property values, each labelled, with its provenance', async () => {
		await page.evaluate(() => globalThis.__library.runs.record({ model: { crate: 'e2e', version: '0', sha256: 'aa' }, scenario: null, inputs: { invented: true }, packs: [], summary: [{ name: 'x', value: 1.5, unit: 'K' }] }));
		before = await others();
		expect(before.nodes > 0 && before.bookmark && before.runs.length === 1, JSON.stringify(before));
		const clash = await call(page, 'import', [paper('e2e-first', { doi: '10.1017/9781009157896' }), FIRST[0][2]], FIRST[1]);
		expect(clash.name === 'ImportRefused' && /doi-duplicate/.test(clash.error), JSON.stringify(clash));
		same(await storesOnDisk(page), ['wdm-workspace'], 'stores after a refused import');

		const report = await call(page, 'import', ...FIRST);
		expect(report.value?.written.length === 3, JSON.stringify(report));
		const written = await dump(page);
		expect(written.nodes.length === 3 && written.links.length === 2, JSON.stringify(written.links));
		await page.reload();
		await mount(page);
		await call(page, 'list');
		same(await dump(page), written, 'after the reload');

		const unlabelled = await page.evaluate(async (fields) => {
			const where = ["coalesce(n.origin, '') <> 'local-import'", "NOT coalesce(n.label, '') STARTS WITH 'Imported by you, not reviewed by the project'", ...fields.map((f) => `n.${f} IS NULL`)].join(' OR ');
			return (await globalThis.__library.constellation.query('library', `MATCH (n) WHERE ${where} RETURN count(n) AS n`)).rows[0].n;
		}, PROVENANCE);
		expect(unlabelled === 0, `${unlabelled} nodes without label or provenance`);
		const exported = await page.evaluate(async () => (await globalThis.__library.library.entries()).map(globalThis.__library.formatEntry));
		const given = await page.evaluate((entries) => entries.map(globalThis.__library.formatEntry), [...FIRST[0]].sort((a, b) => (a.id < b.id ? -1 : 1)));
		same(exported, given, 'exported entries');
		return `${written.nodes.length} nodes, ${written.links.length} relationships`;
	});

	await check('library-shared-links', 'links to the shared graph are found in the real knowledge store', async () => {
		const { value } = await call(page, 'sharedLinks');
		same(value.map(({ from, relationship, id, node }) => [from, relationship, id, node?.type]), [['e2e-first-tcr', 'ABOUT', 'transient-climate-response', 'Concept'], ['e2e-first-tcr', 'CONTRASTS_WITH', 'ar6-tcr', 'Claim']], 'links');
		expect(value[1].node.properties.value === 1.8, JSON.stringify(value[1]));
	});

	await check('library-second-tab', 'a second tab is told that another tab owns the library, and an import there is refused with that reason', async () => {
		const other = await mount(await open(QUIET_PAGE, { context }));
		const { value: list } = await call(other, 'list');
		expect(list.exists && !list.available && /belongs to another tab/.test(list.reason), JSON.stringify(list));
		const refused = await call(other, 'import', ...SECOND);
		expect(refused.error === list.reason, JSON.stringify(refused));
		expect(/another tab/.test((await call(other, 'delete')).error), 'the second tab may delete it');
		expect((await dump(page)).nodes.length === 3, 'the library changed');
		// The one that waits must not bring a deleted library back.
		expect(!(await call(page, 'delete')).error, 'it was not deleted');
		await other.waitForFunction(() => !globalThis.__library.constellation.has('library'));
		const left = await storesOnDisk(other);
		expect(!left.includes('wdm-library'), `on disk: ${left}`);
		await other.close();
		expect((await call(page, 'import', ...FIRST)).value, 'it could not be made again');
		return list.reason;
	});

	await check('library-stopped-write', 'a worker stopped, or killed with its tab, during a write leaves the whole import or none of it', async () => {
		const CLAIMS = 400;
		const version = (v) => [[paper('e2e-bulk', { title: `Version ${v}` }), ...Array.from({ length: CLAIMS }, (_, i) => claim(`e2e-bulk-${i}`, 'e2e-bulk', { statement: `Version ${v}` }))], provenance('e2e-bulk')];
		// Import, and `stop` the worker `after` ms into the transaction. Resolves with how long the transaction took.
		const write = (args, after = null) =>
			page.evaluate(async ([a, wait]) => {
				const { library, constellation: c } = globalThis.__library;
				let restarted;
				let took;
				c.transaction = (...rest) => {
					const began = performance.now();
					console.log('transaction begins');
					if (wait !== null) restarted = new Promise((resolve) => setTimeout(resolve, wait)).then(() => c.restartWorker('workspace', 'stopped by a check'));
					return Object.getPrototypeOf(c).transaction.apply(c, rest).finally(() => (took = performance.now() - began));
				};
				await library.import(...a).catch(() => {});
				delete c.transaction;
				await restarted;
				return took;
			}, [args, after]);
		// A tab that crashes takes its worker with it at once.
		const crash = async (args, after) => {
			const session = await context.newCDPSession(page);
			const begins = page.waitForEvent('console', (message) => message.text() === 'transaction begins');
			const crashed = page.waitForEvent('crash');
			write(args).catch(() => {});
			await begins;
			await page.waitForTimeout(after);
			session.send('Page.crash').catch(() => {});
			await crashed;
			await page.close();
			page = await mount(await open(QUIET_PAGE, { context }));
			await call(page, 'list');
		};
		const full = await write(version(0));
		let now = 0;
		let next = 1;
		const said = [];
		for (const [how, stop] of [['stopped', write], ['killed', crash]]) {
			const seen = [];
			for (const fraction of [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
				await stop(version(next), full * fraction);
				const { nodes, links } = await dump(page);
				const bulk = nodes.filter((n) => n.p.source_id === 'e2e-bulk');
				const versions = [...new Set(bulk.map((n) => n.p.title ?? n.p.statement))];
				expect(bulk.length === CLAIMS + 1 && versions.length === 1, `${how} at ${fraction}: ${bulk.length} nodes of ${versions}`);
				expect(links.length === CLAIMS + 2 && nodes.length === CLAIMS + 4, `${how} at ${fraction}: ${links.length} relationships, ${nodes.length} nodes`);
				const got = Number(versions[0].split(' ')[1]);
				expect(got === next || got === now, `${how} at ${fraction}: version ${got}, neither ${now} nor ${next}`);
				seen.push(got === next ? 'all' : 'none');
				now = got;
				next += 1;
			}
			said.push(`${how}: ${seen.join(', ')}`);
			// Chromium lets a stopped worker finish what it is doing for a while, so only a killed one is sure to be cut off.
			if (how === 'killed') expect(seen.includes('none'), `no write of ${Math.round(full)} ms was cut off`);
		}
		expect((await call(page, 'remove', 'e2e-bulk')).value.length === CLAIMS + 1, 'it was not removed');
		return `a write of ${Math.round(full)} ms, at 0 to 90% of it; ${said.join('; ')}`;
	});

	await check('library-others-untouched', 'after an import, a replacement, a removal and a deletion, knowledge and workspace are as they were', async () => {
		// A new session has its own bookmarks: compare within one.
		const start = await others();
		for (const key of ['nodes', 'relationships', 'runs']) same(start[key], before[key], key);
		expect(!(await call(page, 'import', ...SECOND)).error, 'import');
		const replaced = await call(page, 'import', [paper('e2e-first', { title: 'A new title' }), ...FIRST[0].slice(1)], FIRST[1]);
		expect(replaced.value?.replaced, JSON.stringify(replaced));
		expect((await dump(page)).links.some((l) => l.a === 'e2e-second-tcr' && l.b === 'e2e-first-tcr' && l.type === 'SUPPORTS'), 'the other import lost its link');
		expect((await call(page, 'remove', 'e2e-second')).value?.length === 2, 'removal');
		same(await others(), start, 'before the deletion');
		await call(page, 'delete');
		same(await storesOnDisk(page), ['wdm-workspace'], 'stores on disk');
		same(await others(), start, 'after the deletion');
		await page.reload();
		await mount(page);
		const again = await others();
		same([again.available, again.runs], [true, before.runs], 'the workspace after a reload');
		return `knowledge: ${start.nodes} nodes, ${start.relationships} relationships, ${start.bookmark}; workspace: ${start.runs.length} run`;
	});

	await check('library-look-and-import', 'an import that starts while a component looks for the library creates it', async () => {
		// With the reference entries downloaded, nothing but the look is waited for.
		expect((await call(page, 'import', ...FIRST)).value, 'first import');
		await call(page, 'delete');
		const outcome = await page.evaluate(async (args) => {
			const { library, openStore } = globalThis.__library;
			const looking = openStore('library');
			const importing = library.import(...args).then((report) => report.written.length, (err) => err.message);
			return [(await looking).status, await importing];
		}, FIRST);
		same(outcome, ['absent', 3], 'what the component and the import got');
		same(await storesOnDisk(page), ['wdm-library', 'wdm-workspace'], 'stores on disk');
		await call(page, 'delete');
	});

	await check('library-reference-size', 'the reference entries are as large as their manifest says', async () => {
		const answer = await page.evaluate(async (root) => {
			const manifest = await (await fetch(`${root}/knowledge-entries/manifest.json`)).json();
			return { listed: manifest.files[0].bytes, got: (await (await fetch(`${root}/knowledge-entries/entries.json`)).arrayBuffer()).byteLength };
		}, base);
		expect(answer.listed === answer.got && statSync(join(appDir, 'build', 'knowledge-entries', 'entries.json')).size === answer.got, JSON.stringify(answer));
		return `${answer.got} bytes`;
	});
};
