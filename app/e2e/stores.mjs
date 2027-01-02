// The Stores page and the runtime under it, in a real browser: real workers, OPFS, Web Locks and
// several tabs. The orders of events that need more control are in src/lib/runtime/constellation.test.ts.

const rt = (page, method, ...args) => page.evaluate(([m, a]) => globalThis.__wdm.constellation[m](...a), [method, args]);
const row = (page, name) => page.locator(`[data-testid=stores] tr[data-store="${name}"]`);
const inState = (page, name, status) => row(page, name).and(page.locator(`[data-status="${status}"]`));
const ready = (page, name = 'workspace') => inState(page, name, 'ready').waitFor({ timeout: 60_000 });
const booted = (page) => page.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 60_000 });
const ENGINE = /relate_bg[^/]*\.wasm$/;

/** Hold back every request for a URL until `release` is called. */
async function stall(target, url) {
	let release;
	const open = new Promise((resolve) => (release = resolve));
	let asked;
	const reached = new Promise((resolve) => (asked = resolve));
	await target.route(url, async (route) => {
		asked();
		await open;
		await route.continue().catch(() => {});
	});
	return { reached, release };
}

async function ask(page, store, cypher) {
	await page.getByTestId('console-store').selectOption(store);
	await page.getByTestId('cypher').fill(cypher);
	await page.getByTestId('run').click();
}

export default async ({ check, expect, open, newContext }) => {
	const page = await open('stores');
	await booted(page);

	await check('stores-placeholder', 'stores opened from a pack whose manifest says placeholder are labelled, and so are their forks', async () => {
		await page.getByTestId('fork').click();
		await ready(page, 'scenario-1');
		const marked = await page.evaluate(async () => {
			const json = async (url) => (await fetch(url)).json();
			const knowledge = (await json('packs/knowledge/manifest.json')).placeholder;
			const atlas = (await json('bundles/atlas-native.json')).build.placeholder;
			// The page opens no placeholder of its own any more, so bring the sample pack.
			const c = globalThis.__wdm.constellation;
			await c.addStore({ name: 'sample', kind: 'memory', worker: 'scenarios', source: { type: 'pack', url: 'packs/atlas/manifest.json' } });
			await c.fork('sample', 'sample-fork');
			const sample = (await json('packs/atlas/manifest.json')).placeholder;
			return { knowledge, atlas, 'scenario-1': knowledge, workspace: false, sample, 'sample-fork': sample };
		});
		for (const [name, placeholder] of Object.entries(marked)) {
			const label = await row(page, name).getByText('contains placeholders').count();
			expect(label === (placeholder ? 1 : 0), `${name}: manifest says ${placeholder}, ${label} labels`);
			const option = await page.getByTestId('console-store').locator(`option[value="${name}"]`).textContent();
			expect(/contains placeholders/.test(option) === placeholder, `${name} in the console: ${option}`);
		}
		expect(marked.sample && !marked.atlas, JSON.stringify(marked));
		for (const name of ['sample-fork', 'sample']) await rt(page, 'removeStore', name);
		return JSON.stringify(marked);
	});

	await check('stores-console-integers', 'the console shows integers beyond 2^53 exactly', async () => {
		await ask(page, 'workspace', 'RETURN 9007199254740993 AS big, [-9223372036854775807] AS list');
		// allTextContents does not wait, so wait for this query's answer first.
		await page.locator('[data-testid=result] th').filter({ hasText: 'big' }).waitFor();
		const cells = await page.locator('[data-testid=result] tbody td').allTextContents();
		expect(cells[0] === '9007199254740993' && cells[1] === '[-9223372036854775807]', cells.join());
		return cells.join(', ');
	});

	await check('stores-console-latest', 'a slow answer does not replace the answer to a later question', async () => {
		await page.evaluate(() => {
			const c = globalThis.__wdm.constellation;
			const query = c.query.bind(c);
			globalThis.slow = new Promise((resolve) => (globalThis.release = resolve));
			c.query = async (store, cypher, ...rest) => {
				const answer = await query(store, cypher, ...rest);
				if (cypher.includes('slow')) await globalThis.slow;
				return answer;
			};
		});
		await ask(page, 'workspace', "RETURN 'slow' AS answer");
		await ask(page, 'atlas', "RETURN 'quick' AS answer");
		const cell = page.locator('[data-testid=result] tbody td');
		await cell.filter({ hasText: 'quick' }).waitFor();
		await page.evaluate(async () => {
			globalThis.release();
			await new Promise((resolve) => setTimeout(resolve, 100));
			delete globalThis.__wdm.constellation.query;
		});
		expect((await cell.textContent()) === 'quick', `shown: ${await cell.textContent()}`);
	});

	await check('stores-types', 'transfer and fork keep numbers and types, and refuse what they cannot carry', async () => {
		const out = await page.evaluate(async () => {
			const c = globalThis.__wdm.constellation;
			await c.addStore({ name: 'src', kind: 'memory', worker: 'scenarios' });
			await c.execute('src', 'CREATE (:T {key: "t", warming: 1.0, big: 9007199254740993, third: 1.0/3})');
			const copy = { from: 'src', read: 'MATCH (t:T) RETURN properties(t) AS p', to: 'workspace', write: 'UNWIND $rows AS row CREATE (t:T) SET t = row.p' };
			await c.transfer(copy);
			await c.fork('src', 'dst');
			const read = 'MATCH (t:T) RETURN t.warming / 2 AS half, toString(t.big) AS big, t.third = 1.0/3 AS third, valueType(t.warming) AS type';
			const answers = [];
			for (const store of ['src', 'workspace', 'dst']) answers.push(JSON.stringify((await c.query(store, read)).rows));
			await c.execute('workspace', 'MATCH (t:T) DELETE t');
			await c.execute('src', 'MATCH (t:T) SET t.when = date("2027-01-01")');
			const refused = await c.transfer(copy).then(() => 'accepted', (e) => e.message);
			// A UUID, and a date beside properties that make the node look like a point.
			const others = [];
			for (const props of ['u: uuid()', 'srid: 4326, crs: "EPSG:4326", observed: date("2020-01-01")']) {
				await c.execute('src', `MATCH (t:T) SET t = {key: "t", ${props}}`);
				others.push(await c.transfer(copy).then(() => 'accepted', (e) => e.message));
			}
			const left = (await c.query('workspace', 'MATCH (t:T) RETURN count(t) AS n')).rows[0].n;
			for (const store of ['src', 'dst']) await c.removeStore(store);
			return { answers, refused, others, left };
		});
		expect(new Set(out.answers).size === 1 && out.answers[0].includes('"half":0.5') && out.answers[0].includes('9007199254740993'), out.answers.join(' | '));
		expect(/DATE/.test(out.refused) && out.left === 0, `${out.refused}; ${out.left} rows left`);
		expect(/"p\.u" is of type UUID/.test(out.others[0]) && /"p\.observed" is of type DATE/.test(out.others[1]), out.others.join(' | '));
		return out.answers[0];
	});

	await check('stores-durable-mark', 'a durable store keeps the placeholder mark of the pack it was filled from, and says so when it is lost', async () => {
		const context = await newContext();
		const p = await open('stores', { context });
		await booted(p);
		const label = row(p, 'kept').locator('.badge.placeholder');
		await p.evaluate(async () => {
			const source = { type: 'pack', url: 'packs/atlas/manifest.json' };
			await globalThis.__wdm.constellation.addStore({ name: 'kept', kind: 'opfs', worker: 'kept', source });
		});
		await ready(p, 'kept');
		const first = await label.textContent();
		// The pack is out of reach from here on; the contents are on disk.
		await context.route(/packs\/atlas\/manifest\.json$/, (route) => route.abort());
		await rt(p, 'restartWorker', 'kept');
		await ready(p, 'kept');
		const second = await label.textContent();
		await p.evaluate(() => localStorage.clear());
		await rt(p, 'restartWorker', 'kept');
		await label.filter({ hasText: 'may contain placeholders' }).waitFor({ timeout: 10_000 });
		expect(first === 'contains placeholders' && second === first, `${first}, then ${second}`);
	});

	await check('stores-memory', 'the meter drops after a replacement and the worker row shows its budget, reason and time', async () => {
		const context = await newContext();
		try {
			const p = await open('stores', { context });
			await booted(p);
			const result = await p.evaluate(async () => {
				const c = globalThis.__wdm.constellation;
				const worker = () => c.snapshot().workers.find((w) => w.id === 'reference');
				const standard = worker().memoryBudgetBytes;
				const source = c.snapshot().stores.find((s) => s.name === 'knowledge').source;
				// A second copy lets the harness give the worker a smaller budget.
				const budget = worker().wasmBytes + 12 * 1024 * 1024;
				await c.addStore({ name: 'extra', source, worker: 'reference', kind: 'bundle-readonly', memoryBudgetBytes: budget });
				if (worker().restarts || worker().wasmBytes >= budget) throw new Error('No headroom for the test query');
				const before = await c.stats('knowledge');
				let peak = 0;
				const stop = c.subscribe((state) => {
					peak = Math.max(peak, state.workers.find((w) => w.id === 'reference').wasmBytes);
				});
				const refusal = await c.query('knowledge', 'UNWIND range(1, 400000000) AS i WITH collect(i) AS xs RETURN size(xs) AS n')
					.then(() => 'accepted', (err) => err.message);
				const after = await c.stats('knowledge');
				stop();
				return { standard, before, peak, after, budget, refusal, worker: worker() };
			});
			const { standard, before, peak, after, budget, refusal, worker } = result;
			expect(standard === 256 * 1024 * 1024, String(standard));
			expect(/single value of/.test(refusal), refusal);
			expect(peak > budget && worker.wasmBytes < budget && worker.restarts === 1, JSON.stringify(result));
			expect(before.nodes > 0 && before.nodes === after.nodes && before.relationships === after.relationships, JSON.stringify(result));
			const item = p.locator('[data-testid=workers] tr[data-worker=reference][data-restarts="1"]');
			await item.getByTestId('memory-restart').filter({ hasText: 'after exceeding the budget' }).waitFor();
			const timestamp = await item.locator('time').getAttribute('datetime');
			expect(Date.parse(timestamp) === worker.lastMemoryReplacement, timestamp);
			const meter = await item.locator('meter').evaluate((m) => [m.value, m.max]);
			expect(meter[0] === worker.wasmBytes && meter[1] === budget, JSON.stringify(meter));
			const mib = (bytes) => (bytes / 1048576).toFixed(1);
			const text = await item.innerText();
			expect(text.includes(`${mib(worker.wasmBytes)} MiB of ${mib(budget)} MiB`), text);
			return `${mib(peak)} to ${mib(worker.wasmBytes)} MiB, replacement and reopen ${worker.replacementMs.toFixed(1)} ms`;
		} finally {
			await context.close();
		}
	});

	await check('stores-crash-limit', 'a worker that keeps failing is reported as given up, and can be tried again', async () => {
		const worker = page.locator('[data-testid=workers] tr[data-worker=reference]');
		const notice = page.getByTestId('notice');
		await page.getByTestId('victim').selectOption('reference');
		for (let i = 1; i <= 4; i += 1) {
			await page.getByTestId('kill').click();
			await worker.and(page.locator(`[data-restarts="${i}"]`)).waitFor({ timeout: 30_000 });
			await notice.filter({ hasText: 'replaced' }).waitFor();
		}
		const said = await notice.textContent();
		expect(/was not replaced/.test(said), `after the fourth crash the page says: ${said}`);
		await worker.getByRole('button', { name: 'Try again' }).click();
		await ready(page, 'knowledge');
		await ready(page, 'atlas');
		await notice.filter({ hasText: 'was restarted' }).waitFor();
		return said;
	});

	await check('stores-stalled-pack', 'a download that stalls holds up its own store only', async () => {
		const context = await newContext();
		const gate = await stall(context, /bundles\/atlas-native\.rl$/);
		const p = await open('stores', { context });
		await gate.reached;
		await ready(p, 'knowledge');
		await ready(p, 'workspace');
		await p.getByTestId('copy').click();
		await p.getByTestId('notice').filter({ hasText: /Copied \d+ rows/ }).waitFor();
		await ask(p, 'knowledge', 'MATCH (s:Scenario) RETURN count(s) AS n');
		await p.getByTestId('result').waitFor();
		expect(await p.getByTestId('fork').isEnabled(), 'the atlas holds up a fork of knowledge');
		gate.release();
		await ready(p, 'atlas');
		await booted(p);

		const other = await newContext();
		const second = await stall(other, /packs\/knowledge\/nodes\.Scenario\.jsonl$/);
		const q = await open('stores', { context: other });
		await second.reached;
		await ready(q, 'atlas');
		expect(await q.getByTestId('fork').isDisabled(), 'knowledge can be forked before it is there');
		second.release();
		await ready(q, 'knowledge');
		await q.locator('[data-testid=fork]:enabled').waitFor();
	});

	await check('stores-bundle-report', 'without a readable build report the page says so and opens knowledge from its pack', async () => {
		const context = await newContext();
		await context.route(/bundles\/knowledge\.json$/, (route) => route.fulfill({ status: 404, body: 'gone' }));
		const p = await open('stores?knowledge=bundle', { context });
		await booted(p);
		for (const name of ['knowledge', 'atlas', 'workspace']) await ready(p, name);
		const notice = await p.getByTestId('notice').textContent();
		expect(/build report could not be read \(HTTP 404\)/.test(notice), notice);
		return notice;
	});

	await check('stores-bundle-navigation', 'leaving the page before the build report arrives, and coming back, leaves one runtime', async () => {
		const context = await newContext();
		const gate = await stall(context, /bundles\/knowledge\.json$/);
		const p = await open('stores?knowledge=bundle', { context });
		await gate.reached;
		const links = p.getByRole('navigation', { name: 'Pages' }).getByRole('link');
		await links.filter({ hasText: 'FaIR' }).click();
		await p.waitForFunction(() => document.title.startsWith('FaIR'));
		gate.release();
		await links.filter({ hasText: 'Stores' }).click();
		await booted(p);
		await ready(p);
		const held = await p.evaluate(async () => (await navigator.locks.query()).held.length);
		expect(held === 1, `${held} locks held`);
	});

	await check('stores-handover-opening', 'a tab asked for the workspace while still opening it gives it up; one tab owns it throughout', async () => {
		const context = await newContext();
		const one = await context.newPage();
		const first = await stall(one, ENGINE);
		const other = await context.newPage();
		const second = await stall(other, ENGINE);
		const url = page.url();
		await one.goto(url);
		await first.reached;
		await other.goto(url);
		await second.reached;
		await row(other, 'workspace').getByRole('button', { name: 'Take over here' }).click();
		await inState(one, 'workspace', 'owned-elsewhere').waitFor();
		first.release();
		await booted(one);
		const refused = await rt(one, 'execute', 'workspace', 'CREATE (:X)').then(() => 'accepted', (e) => e.message);
		expect(/owned-elsewhere/.test(refused), `the tab that gave it up: ${refused}`);
		second.release();
		await ready(other);
		await rt(other, 'execute', 'workspace', 'CREATE (:X)');
		expect((await row(one, 'workspace').getAttribute('data-status')) === 'owned-elsewhere', 'both tabs act as owner');
	});

	await check('stores-three-tabs', 'Take over here gives the workspace to the tab that was clicked, twice or once, and it can be taken back', async () => {
		const context = await newContext();
		const tabs = [];
		for (let i = 0; i < 3; i += 1) {
			tabs.push(await open('stores', { context }));
			await booted(tabs[i]);
		}
		for (const next of [2, 0, 1, 2]) {
			await row(tabs[next], 'workspace').getByRole('button', { name: 'Take over here' }).dblclick();
			await ready(tabs[next]);
			await tabs[next].waitForTimeout(300);
			const states = await Promise.all(tabs.map((t) => row(t, 'workspace').getAttribute('data-status')));
			expect(states.every((s, i) => s === (i === next ? 'ready' : 'owned-elsewhere')), `after tab ${next}: ${states}`);
		}
	});
};
