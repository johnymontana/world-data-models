// A complete import with synthetic credentials. Every service request is
// intercepted, including the registry lookups. No provider account is needed.
import { readFileSync } from 'node:fs';
import { formatEntry, libraryLabel, quantityInContext } from '../../knowledge/core/index.mjs';
import { DOI, RETRACTED, PREPRINT, KEYS, FULL_TEXT, liveOrigins, nodeImport, stubIntake, checkStorage } from './fixtures/import.mjs';
import { QUIET_PAGE, bundleLibrary, mountLibrary } from './lib/library.mjs';

export { liveOrigins };

const markers = Object.values(KEYS);
const hasKey = (text) => markers.some((marker) => text.includes(marker));
const timeout = 60_000;

// Trace the renderer thread that handles this page, including short tasks
// below the Long Tasks API's 50 ms threshold. Keep no trace on disk.
async function measure(page) {
	const client = await page.context().newCDPSession(page);
	const events = [];
	client.on('Tracing.dataCollected', ({ value }) => events.push(...value));
	await client.send('Tracing.start', { categories: 'disabled-by-default-devtools.timeline,blink.user_timing', transferMode: 'ReportEvents' });
	await page.evaluate(() => performance.mark('begin-import'));
	return async () => {
		await page.evaluate(() => performance.mark('end-import'));
		const done = new Promise((resolve) => client.once('Tracing.tracingComplete', resolve));
		await client.send('Tracing.end');
		await done;
		await client.detach();
		const begin = events.find((e) => e.name === 'begin-import');
		const end = events.find((e) => e.name === 'end-import');
		const tasks = events.filter((e) => e.name === 'RunTask' && e.pid === begin.pid && e.tid === begin.tid &&
			e.dur > 0 && e.ts + e.dur >= begin.ts && e.ts <= end.ts);
		if (!tasks.length) throw new Error('No page tasks in the trace');
		return `${tasks.length} tasks, longest ${(Math.max(...tasks.map((e) => e.dur)) / 1000).toFixed(3)} ms`;
	};
}

export default async (t) => {
	const { check, expect, newContext, open, url, appDir, base } = t;
	const code = await bundleLibrary(appDir, base);
	const known = JSON.parse(readFileSync(new URL('../static/knowledge-entries/entries.json', import.meta.url), 'utf8')).entries.find((e) => e.type === 'Source' && e.doi).doi;

	async function profile(run) {
		const context = await newContext();
		try {
			let leaked = false;
			context.on('console', (message) => { leaked ||= hasKey(message.text()); });
			const stub = await stubIntake(context, url);
			const page = await open('import', { context });
			await page.getByTestId('form').waitFor();
			expect(stub.requests.length === 0, 'an outside request at page load');
			const value = await run(page, stub);
			stub.verify();
			expect(!leaked, 'a marker appeared in console output');
			return value;
		} finally {
			await context.close();
		}
	}

	async function step(page, to) {
		await page.waitForFunction((name) => ['error', name].includes(document.activeElement?.dataset.testid), to, { timeout });
		const active = await page.evaluate(() => document.activeElement?.dataset.testid);
		expect(active === to, `expected focus on ${to}, got ${active}`);
	}
	async function labels(page) {
		const controls = page.locator('main input, main select, main textarea, main button');
		for (const control of await controls.all()) {
			expect(await control.evaluate((el) => el.tabIndex >= 0 && (el.labels?.[0]?.innerText.trim() || el.innerText.trim())), 'missing label or keyboard access');
		}
	}
	async function start(page, stub, choice, doi = DOI, full = false, measureTime = false) {
		const previous = stub.requests.length;
		await page.getByTestId('provider').selectOption(choice);
		for (const name of choice.split('+')) {
			const input = page.getByTestId(name);
			expect(await input.getAttribute('type') === 'password' && await input.getAttribute('autocomplete') === 'off', 'unprotected input');
			await input.fill(KEYS[name]);
		}
		await page.getByTestId('doi').fill(doi);
		if (full && choice === 'openai+anthropic') await page.getByTestId('text').fill(FULL_TEXT);
		else if (full) await page.getByTestId('file').setInputFiles({ name: 'paper.html', mimeType: 'text/html', buffer: Buffer.from(FULL_TEXT) });
		await labels(page);
		expect(stub.requests.length === previous, 'a request before starting');
		const finish = measureTime ? await measure(page) : null;
		await page.getByTestId('start').press('Enter');
		return { previous, finish };
	}

	async function confirm(page, stub, previous) {
		await step(page, 'confirm');
		const requests = stub.requests.slice(previous);
		expect(requests.length && requests.every((r) => r.step === 'registry'), 'expected only registry calls before confirmation');
		const html = await page.content();
		const storage = await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage, document.cookie]));
		expect(!hasKey(html + storage) && await page.locator('input[type=password]').count() === 0, 'marker retained after submission');
		expect(await page.locator('main select').count() === 0, 'source kind is editable');
		await labels(page);
		await page.getByTestId('accept').press('Enter');
	}

	async function preview(page, stub, choice, full, measureTime = false, prior = []) {
		const [extract, checking = extract] = choice.split('+');
		const { previous, finish } = await start(page, stub, choice, DOI, full, measureTime);
		await step(page, 'confirm');
		const shown = await page.locator('main').innerText();
		const names = { anthropic: 'Anthropic', openai: 'OpenAI' };
		const consent = await page.getByTestId('consent').innerText();
		expect(consent.includes(names[extract] + ' can receive') && consent.includes(names[checking] + ' checks'), 'consent names the wrong provider');
		expect(shown.includes('does not say whether it was peer reviewed'), 'registry doubt missing');
		expect(Boolean(prior.length) === Boolean(await page.getByTestId('replace').count()), 'replacement notice');
		await confirm(page, stub, previous);
		await step(page, 'preview');
		const timing = finish ? await finish() : '';
		const model = stub.requests.slice(previous).filter((r) => ['extract', 'check'].includes(r.step));
		expect(model.map((r) => r.provider).join() === [extract, checking].join(), 'wrong extraction or checking provider');
		const now = await page.locator('details').filter({ hasText: 'Import tool' }).textContent();
		const reference = await nodeImport({ extract, check: checking, text: full ? FULL_TEXT : undefined,
			now: now.match(/\d{4}-\d\d-\d\dT[0-9:.]+Z/)[0], library: prior, replaces: prior.map((e) => e.id) });
		expect(reference.status === 'entries' && reference.claims.length === 2, 'Node did not propose both claims');
		const source = reference.entries.find((e) => e.type === 'Source');
		expect((await page.getByTestId('preview-source').innerText()).includes(libraryLabel(source)), 'missing local source label');
		for (const row of reference.claims) {
			const claim = page.locator(`[data-testid=claim][data-id="${row.id}"]`);
			const entry = reference.entries.find((e) => e.id === row.id);
			const words = await claim.textContent();
			expect(words.includes(libraryLabel(entry, () => source)) && words.includes(entry.statement), 'claim text or status');
			expect(words.includes(full ? 'From the full text' : 'From the abstract only'), 'wrong evidence label');
			for (const [id, value] of Object.entries({ quantity: quantityInContext(entry.quantity), snippet: row.snippet, locator: row.locator, check: row.check_result })) {
				expect((await claim.getByTestId(id).textContent()) === value, `preview ${id} differs`);
			}
		}
		expect((await page.getByTestId('tokens').innerText()).includes('240 input · 84 output · 324 total'), 'wrong token counts');
		expect((await page.getByTestId('removed').innerText()).includes(reference.removed[0].reason), 'no reason for removal');
		expect((await page.getByTestId('relation').first().innerText()).includes('ar6-ecs'), 'missing graph comparison');
		await labels(page);
		return { entries: reference.entries, timing };
	}

	async function keep(page, entries) {
		await page.getByTestId('keep').press('Enter');
		await step(page, 'saved');
		const links = page.locator('main li[data-saved]');
		expect(await links.count() === entries.length, 'wrong saved count');
		for (const entry of entries) {
			const item = page.locator(`[data-saved="${entry.id}"]`);
			const url = new URL(await item.locator('a').evaluate((link) => link.href));
			expect(url.searchParams.get('id') === entry.id && url.searchParams.get('store') === 'library', 'wrong library link');
			expect((await item.textContent()).includes(libraryLabel(entry, (id) => entries.find((e) => e.id === id))), 'missing saved label');
		}
	}

	// A fresh document releases the store. Open the same one via the library's
	// existing browser harness, independently of the importer's success report.
	async function readBack(page, expected) {
		await page.goto(new URL(QUIET_PAGE, url).href);
		await checkStorage(page);
		await mountLibrary(page, code);
		const stored = await page.evaluate(async () => {
			const { library, formatEntry } = globalThis.__library;
			return { rows: (await library.entries()).map(formatEntry), list: await library.list() };
		});
		const want = expected.map(formatEntry).sort();
		expect(stored.rows.length === want.length && stored.rows.sort().every((text, i) => text === want[i]), 'entries differ from Node');
		expect(stored.list.available && stored.list.imports.length === Number(Boolean(want.length)), 'wrong number of imports');
		if (want.length) expect(stored.list.imports[0].confirmed === want.length, 'missing confirmations');
		else expect(!stored.list.exists, 'the page created a library before Keep');
		await page.goto(new URL('import', url).href);
		await page.reload();
		await page.getByTestId('form').waitFor();
		expect(await page.getByTestId('anthropic').inputValue() === '', 'the password field retained a marker on reload');
	}

	for (const choice of ['anthropic', 'openai', 'anthropic+openai', 'openai+anthropic']) {
		await check(`import-${choice}`, 'all proposed entries equal the Node entries byte for byte, and credentials stay with their own provider', () => profile(async (page, stub) => {
			const full = choice.includes('+');
			const { entries, timing } = await preview(page, stub, choice, full, choice === 'anthropic+openai');
			await keep(page, entries);
			await readBack(page, entries);
			return `${entries.length} entries from ${full ? FULL_TEXT.length + ' characters' : 'the abstract'} ${timing}`.trim();
		}));
	}

	await check('import-replace', 'an explicit replacement with a claim unchecked has one fewer claim and still one source', () => profile(async (page, stub) => {
		const { entries } = await preview(page, stub, 'openai', false);
		await keep(page, entries);
		await page.getByTestId('again').press('Enter');
		const again = await preview(page, stub, 'openai', false, false, entries);
		const drop = page.getByTestId('claim').last();
		const id = await drop.getAttribute('data-id');
		await drop.getByRole('checkbox').press('Space');
		expect(!(await drop.getByRole('checkbox').isChecked()), 'claim stayed checked');
		const remaining = again.entries.filter((e) => e.id !== id);
		expect(remaining.length === 2, 'expected a source and one claim');
		await page.locator('[data-testid=keep]:enabled').waitFor();
		expect((await page.locator('main').innerText()).includes('2 entries added'), 'the comparison still includes the dropped claim');
		await keep(page, remaining);
		await readBack(page, remaining);
	}));

	await check('import-stop', 'Stop aborts an active request and the page can import again and discard without writing', () => profile(async (page, stub) => {
		const { previous } = await start(page, stub, 'openai');
		await step(page, 'confirm');
		const stop = stub.hold();
		await confirm(page, stub, previous);
		await stop.started;
		const aborted = stop.aborted;
		await page.getByTestId('stop').press('Enter');
		await aborted;
		await step(page, 'form');
		await preview(page, stub, 'anthropic', false);
		await page.getByTestId('discard').press('Enter');
		await step(page, 'form');
		await readBack(page, []);
	}));

	await check('import-refuse', 'a known or retracted work has no Keep and declining a preprint sends nothing to a provider', () => profile(async (page, stub) => {
		for (const [doi, reason] of [[known, 'shared knowledge graph'], [RETRACTED, 'retracted or withdrawn']]) {
			await start(page, stub, 'anthropic', doi);
			await step(page, 'error');
			expect((await page.getByRole('alert').innerText()).includes(reason), 'unexpected stop reason');
			expect(await page.getByTestId('keep').count() === 0, 'can keep a refused article');
			await page.getByTestId('again').press('Enter');
		}
		await start(page, stub, 'anthropic', PREPRINT);
		await step(page, 'confirm');
		await page.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
		await step(page, 'form');
		expect(stub.requests.every((r) => r.step === 'registry'), 'provider call without confirmation');
		await readBack(page, []);
	}));
};
