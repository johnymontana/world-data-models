// The knowledge page against the entry files and the pack's manifest. What is
// expected is read from knowledge/entries/ here, apart from the app's code.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GONE, IMPORTS, LIBRARY_COUNTS, SHARED_SOURCE, earlierReference, sharedEntries } from './fixtures/visitor-library.mjs';
import { QUIET_PAGE, bundleLibrary, callLibrary, mountLibrary } from './lib/library.mjs';
import { waitForState } from './lib/wait.mjs';

const NOT_REVIEWED = 'Imported by you, not reviewed by the project';

export default async ({ appDir, base, check, expect, newContext, open }) => {
	const manifest = JSON.parse(readFileSync(join(appDir, 'static', 'packs', 'knowledge', 'manifest.json'), 'utf8'));
	const counts = Object.fromEntries(manifest.parts.filter((p) => p.kind === 'node').map((p) => [p.label, p.count]));
	const entries = new Map(sharedEntries().map((e) => [e.id, e]));
	const claims = [...entries.values()].filter((e) => e.type === 'Claim');

	const entry = (page, id) => page.locator(`[data-testid=entry][data-entry="${id}"]`);
	const results = (page) => page.getByTestId('results').locator('li[data-entry]');
	const group = (page, heading) => page.locator(`ul[data-group="${heading}"]`);
	const row = (page, id) => page.locator(`li[data-entry="${id}"]`);
	/** Open an entry by its address, with a load of the whole page. */
	const visit = async (page, id, more = '') => {
		await page.goto(`${new URL(page.url()).origin}${base}/knowledge?id=${id}${more}`);
		await entry(page, id).waitFor({ timeout: 60_000 });
	};
	const focused = (page) => page.evaluate(() => ({ tag: document.activeElement.tagName, text: document.activeElement.textContent }));
	const focusOn = (page, text) => page.waitForFunction((t) => document.activeElement.tagName === 'H2' && document.activeElement.textContent.startsWith(t), text);
	/** Go to a control by the keyboard: fails if Tab never reaches it. */
	const tabTo = async (page, locator) => {
		const target = await locator.elementHandle();
		for (let i = 0; i < 400; i += 1) {
			if (await target.evaluate((el) => el === document.activeElement)) return;
			await page.keyboard.press('Tab');
		}
		throw new Error(`Tab does not reach ${locator}`);
	};
	/** Names in the OPFS, two levels deep. */
	const storage = (page) =>
		page.evaluate(async () => {
			const names = [];
			for await (const [name, handle] of await navigator.storage.getDirectory()) {
				names.push(name);
				if (handle.kind === 'directory') for await (const inner of handle.keys()) names.push(`${name}/${inner}`);
			}
			return names;
		});

	/** How many entries the page lists for each type, each list opened by its address. */
	async function listed(page, suffix = '') {
		const out = {};
		for (const type of Object.keys(counts)) {
			await page.goto(`${new URL(page.url()).origin}${base}/knowledge?type=${type}${suffix}`);
			await results(page).first().waitFor({ timeout: 60_000 });
			out[type] = await results(page).count();
			const said = await page.getByTestId('status').textContent();
			expect(said.startsWith(`${out[type]} `), `${type}: ${out[type]} entries listed, the page says "${said}"`);
		}
		return out;
	}
	const sorted = (object) => JSON.stringify(Object.entries(object).sort());

	const page = await open('knowledge');
	await page.getByTestId('questions').waitFor({ timeout: 60_000 });

	await check('knowledge-fresh', 'the page opens in a fresh profile without making a library or starting a worker for one, and shows no control for one', async () => {
		const stores = await page.evaluate(() => navigator.locks.query().then((l) => [...l.held, ...l.pending].map((x) => x.name)));
		const names = await storage(page);
		expect(!names.some((n) => /library/.test(n)) && !stores.some((n) => /library/.test(n)), `${names} ${stores}`);
		expect((await page.getByTestId('hide-library').count()) + (await page.getByTestId('library-note').count()) === 0, 'a library control is shown');
		// The one that serves `knowledge`.
		expect(page.workers().length === 1, `${page.workers().length} workers`);
		return `private storage holds: ${names.join(', ') || 'nothing'}`;
	});

	await check('knowledge-counts', 'the start view and the list of each type hold as many entries as the manifest says', async () => {
		const said = {};
		for (const li of await page.getByTestId('counts').locator('li').all()) said[await li.getAttribute('data-type')] = Number(await li.getByTestId('count').textContent());
		expect(sorted(said) === sorted(counts), `start view ${sorted(said)}, manifest ${sorted(counts)}`);
		const questions = await page.getByTestId('questions').locator('li[data-entry]').count();
		expect(questions === counts.OpenQuestion, `${questions} open questions`);
		const lists = await listed(page);
		expect(sorted(lists) === sorted(counts), `lists ${sorted(lists)}, manifest ${sorted(counts)}`);
		return Object.entries(lists).map(([t, n]) => `${t} ${n}`).join(', ');
	});

	await check('knowledge-claims', 'a claim of every basis shows value, ranges, unit, baseline, date, place and DOI as in its file', async () => {
		const opened = [];
		for (const basis of new Set(claims.map((c) => c.basis))) {
			const of = claims.filter((c) => c.basis === basis);
			// The one with most to compare, and for the baseline one that has it, if there is any.
			const weight = (c) => (c.quantity?.ranges?.length ?? 0) * 2 + (c.quantity?.baseline ? 3 : 0) + (c.quantity?.value === undefined ? 0 : 1) + (entries.get(c.supported_by[0].source).doi ? 1 : 0);
			const claim = of.toSorted((a, b) => weight(b) - weight(a))[0];
			await visit(page, claim.id);
			const field = async (name) => {
				const dd = entry(page, claim.id).locator(`dd[data-field="${name}"]`);
				return (await dd.count()) === 1 ? dd.textContent() : '';
			};
			const { value, ranges = [], unit, baseline = '', period = '', conditions = '' } = claim.quantity;
			const shown = await field('value');
			const wanted = [
				...(value === undefined ? [] : [`${value} ${unit}`]),
				...ranges.map((r) => (r.low === undefined ? `below ${r.high}` : r.high === undefined ? `above ${r.low}` : `${r.low} to ${r.high}`) + ` ${unit} (${[r.meaning, ...(r.confidence ?? [])].join(', ')})`)
			];
			expect(shown === wanted.join('; '), `${claim.id}: value "${shown}", file "${wanted.join('; ')}"`);
			for (const [name, want] of Object.entries({ baseline, period, conditions, as_of: claim.as_of })) {
				expect((await field(name)) === want, `${claim.id}: ${name} "${await field(name)}", file "${want}"`);
			}
			const reviewed = new Set(claim.supported_by.map((s) => entries.get(s.source).peer_reviewed));
			if (reviewed.size === 1) expect((await field('peer_reviewed')) === { yes: 'Yes', no: 'No', unknown: 'Unknown' }[[...reviewed][0]], `${claim.id}: peer reviewed "${await field('peer_reviewed')}", files ${[...reviewed]}`);
			if (claim.confidence) expect((await field('confidence')) === claim.confidence.join(', '), `${claim.id}: confidence ${await field('confidence')}`);
			for (const { source, locator } of claim.supported_by) {
				const line = await group(page, 'Sources').locator(`li[data-entry="${source}"]`).textContent();
				for (const part of Object.values(locator)) expect(line.includes(part), `${claim.id}: "${part}" is not in "${line}"`);
				const { doi, title } = entries.get(source);
				expect(line.includes(title), `${claim.id}: ${line}`);
				if (doi) expect((await group(page, 'Sources').locator(`a[data-doi][href="https://doi.org/${doi}"]`).textContent()) === doi, `${claim.id}: no link to ${doi}`);
			}
			opened.push(`${basis}: ${claim.id}`);
		}
		// Its terms are in its statement, and the file has no field for them.
		await visit(page, 'ar6-amoc-decline');
		const confidence = await entry(page, 'ar6-amoc-decline').locator('dd[data-field=confidence]').textContent();
		expect(confidence.endsWith('see the wording of the statement'), `ar6-amoc-decline: confidence "${confidence}"`);
		return opened.join('; ');
	});

	await check('knowledge-budgets', 'the three budgets for 1.5 °C are three claims, each with its start year, the assessed one first', async () => {
		await visit(page, 'remaining-carbon-budget');
		const wanted = [['ar6-carbon-budget-1-5', 500, 2020, 'assessed'], ['igcc-2025-carbon-budget-1-5', 130, 2026, 'other results, oldest first'], ['gcb-2026-carbon-budget-1-5', 150, 2027, 'other results, oldest first']];
		const ids = await page.locator('ul[data-group^="Claims about it"] li[data-entry]').evaluateAll((all) => all.map((li) => li.dataset.entry));
		for (const [id, value, year, heading] of wanted) {
			expect(ids.filter((i) => i === id).length === 1, `${id} is listed ${ids.filter((i) => i === id).length} times`);
			const text = await group(page, `Claims about it: ${heading}`).locator(`li[data-entry="${id}"]`).textContent();
			expect(text.includes(`${value} GtCO2`) && text.includes(`from the start of ${year}`), `${id}: ${text}`);
		}
		expect(ids.indexOf(wanted[0][0]) < Math.min(ids.indexOf(wanted[1][0]), ids.indexOf(wanted[2][0])), ids.join());
		return wanted.map(([id, value, year]) => `${id}: ${value} from ${year}`).join('; ');
	});

	await check('knowledge-cautions', 'claims to be verified, and claims that rest on an abstract, say so, in lists and in their own view', async () => {
		const abstract = claims.filter((c) => c.supported_by.every((s) => s.evidence_basis === 'abstract'));
		const verify = claims.filter((c) => c.verification === 'to-verify');
		expect(abstract.length > 0 && verify.length > 0, 'the pack has none');
		for (const [of, words] of [[verify, 'To verify: not yet compared with the published source'], [abstract, 'From the abstract only']]) {
			await visit(page, of[0].id);
			const text = await entry(page, of[0].id).innerText();
			expect(text.includes(words), `${of[0].id}: ${text}`);
		}
		await page.goto(`${new URL(page.url()).origin}${base}/knowledge?type=Claim`);
		await results(page).first().waitFor();
		const marked = (words) => results(page).filter({ hasText: words }).count();
		const found = [await marked('To verify:'), await marked('From the abstract only')];
		expect(found.join() === [verify.length, abstract.length].join(), `marked ${found}, files ${verify.length},${abstract.length}`);
		return `${verify.length} to verify, ${abstract.length} from an abstract`;
	});

	await check('knowledge-links', 'links lead in both directions: source, claim, concept, question and the claims that agree or disagree', async () => {
		const wanted = (of, field, id) => of.filter((e) => e[field]?.some((x) => (x.source ?? x) === id)).map((e) => e.id).sort();
		const ids = (locator) => locator.locator('li[data-entry]').evaluateAll((all) => all.map((li) => li.dataset.entry).sort());
		const same = (got, want, what) => expect(want.length > 0 && got.join() === want.join(), `${what}: page ${got}, files ${want}`);
		await visit(page, 'ar6-ecs');
		same(await ids(group(page, 'Supported by these results')), wanted(claims, 'supports', 'ar6-ecs'), 'supports');
		same(await ids(group(page, 'These results contrast with it')), wanted(claims, 'contrasts_with', 'ar6-ecs'), 'contrasts');
		await group(page, 'These results contrast with it').getByRole('link').first().click();
		await entry(page, 'hansen-2025-ecs').waitFor();
		same(await ids(group(page, 'Contrasts with')), ['ar6-ecs'], 'contrasts with');
		await group(page, 'Sources').locator('li[data-entry] a').first().click();
		await entry(page, 'hansen-2025-acceleration').waitFor();
		same(await ids(group(page, 'Claims from this source')), wanted(claims, 'supported_by', 'hansen-2025-acceleration'), 'claims of the source');
		await visit(page, 'equilibrium-climate-sensitivity');
		same(await ids(page.locator('ul[data-group^="Claims about it"]')), wanted(claims, 'about', 'equilibrium-climate-sensitivity'), 'claims of the concept');
		same(await ids(group(page, 'Open questions about it')), wanted([...entries.values()].filter((e) => e.type === 'OpenQuestion'), 'about', 'equilibrium-climate-sensitivity'), 'questions of the concept');
	});

	await check('knowledge-experiments', 'every experiment is listed with a link to its page, is found by its words, and stands with its question', async () => {
		const experiments = [...entries.values()].filter((e) => e.type === 'Experiment');
		const origin = new URL(page.url()).origin;
		const tryIt = (within, name) => within.getByRole('link', { name: `Try it: ${name}`, exact: true });
		for (const { id, name, summary, addresses } of experiments) {
			await page.goto(`${origin}${base}/knowledge?type=Experiment`);
			await results(page).first().waitFor({ timeout: 60_000 });
			await tryIt(row(page, id), name).click();
			await page.locator(`main[data-experiment="${id}"]`).waitFor({ timeout: 60_000 });
			expect(page.url() === `${origin}${base}/experiments/${id.replace(/^experiment-/, '')}`, page.url());
			expect((await page.getByRole('heading', { level: 1 }).textContent()) === name, `${id}: the page has another heading`);
			await page.goto(`${origin}${base}/knowledge?q=${encodeURIComponent(summary)}`);
			await results(page).first().waitFor({ timeout: 60_000 });
			expect((await row(page, id).count()) === 1, `${id} is not found by its summary`);
			await visit(page, addresses);
			expect((await tryIt(group(page, 'Experiments on this question').locator(`li[data-entry="${id}"]`), name).count()) === 1, `${id} is not with its question`);
			await visit(page, id);
			expect((await tryIt(entry(page, id), name).count()) === 1, `${id}: its own view has no link to its page`);
		}
		return experiments.map((e) => e.id).join(', ');
	});

	await check('knowledge-addresses', 'every kind of view is there again after a reload, and an unknown id gives a message', async () => {
		const origin = new URL(page.url()).origin;
		const views = { '': '[data-testid=questions]', '?type=Model': '[data-testid=results]', '?q=aerosol&type=Claim': '[data-testid=results]' };
		for (const e of new Map([...entries.values()].map((x) => [x.type, x])).values()) views[`?id=${e.id}`] = `[data-testid=entry][data-type=${e.type}]`;
		const read = async (selector) => {
			await page.locator(selector).first().waitFor({ timeout: 60_000 });
			return page.locator('main').innerText();
		};
		for (const [address, selector] of Object.entries(views)) {
			await page.goto(`${origin}${base}/knowledge${address}`);
			const before = await read(selector);
			await page.reload();
			const after = await read(selector);
			expect(page.url().endsWith(`/knowledge${address}`) && after === before, `${address} differs after a reload`);
		}
		await page.goto(`${origin}${base}/knowledge?id=no-such-entry`);
		const message = await page.getByTestId('unknown').textContent();
		expect(message.includes('no-such-entry'), message);
		await page.goto(`${origin}${base}/knowledge?id=no-such-entry&library=hide`);
		const fresh = await page.getByTestId('unknown').textContent();
		expect(fresh.includes('no-such-entry') && !/import|hidden|library/i.test(fresh), fresh);
		return `${Object.keys(views).length} addresses`;
	});

	await check('knowledge-keyboard', 'search, results and entries work by keyboard alone; focus goes to the heading of what was opened', async () => {
		await page.goto(`${new URL(page.url()).origin}${base}/knowledge`);
		await page.getByTestId('questions').waitFor({ timeout: 60_000 });
		for (const control of await page.locator('main').locator('input, select, button').all()) {
			const name = await control.evaluate((el) => (el.labels?.[0]?.textContent ?? el.textContent).trim());
			expect(name.length > 0, `a control without a label: ${await control.evaluate((el) => el.outerHTML)}`);
		}
		await tabTo(page, page.getByRole('searchbox', { name: 'Search all entries' }));
		await page.keyboard.type('remaining carbon budget');
		await page.keyboard.press('Enter');
		await page.getByTestId('status').filter({ hasText: /^\d+ entr/ }).waitFor();
		expect((await focused(page)).tag === 'INPUT', 'focus left the search field');
		await tabTo(page, row(page, 'remaining-carbon-budget').getByRole('link'));
		await page.keyboard.press('Enter');
		await focusOn(page, entries.get('remaining-carbon-budget').name);
		await tabTo(page, row(page, 'ar6-carbon-budget-1-5').getByRole('link'));
		await page.keyboard.press('Enter');
		await focusOn(page, entries.get('ar6-carbon-budget-1-5').statement);
		await tabTo(page, page.getByTestId('cypher').locator('summary'));
		await page.keyboard.press('Enter');
		const cypher = await page.getByTestId('cypher').innerText();
		expect(cypher.includes('MATCH (n)-[r]->(m)') && cypher.includes('"ar6-carbon-budget-1-5"'), cypher);
		await page.goBack();
		await focusOn(page, entries.get('remaining-carbon-budget').name);
		await page.goBack();
		await focusOn(page, 'Results for');
		expect((await page.getByTestId('search').inputValue()) === 'remaining carbon budget', 'the search field does not follow the address');
	});

	// A second profile, with a library in it: written by the app's own import, when the shared graph still had one entry more.
	const visitor = await newContext();
	const library = await bundleLibrary(appDir, base);
	const reference = (file) => readFileSync(join(appDir, 'build', 'knowledge-entries', file), 'utf8');
	const earlier = earlierReference(reference('manifest.json'), reference('entries.json'));
	await visitor.route(/knowledge-entries\/manifest\.json$/, (route) => route.fulfill({ contentType: 'application/json', body: earlier.manifest }));
	await visitor.route(/knowledge-entries\/entries\.json$/, (route) => route.fulfill({ contentType: 'application/json', body: earlier.entries }));
	const local = await open('knowledge', { context: visitor });
	await check('knowledge-library-first-import', 'an open page notices the first import in another tab, then shows its entries when that tab closes', async () => {
		await local.getByTestId('questions').waitFor();
		expect(!(await storage(local)).includes('relate/wdm-library'), 'the reader already has a library');
		const owner = await mountLibrary(await open(QUIET_PAGE, { context: visitor }), library);
		try {
			for (const [index, [given, provenance]] of IMPORTS.entries()) {
				const { value, error } = await callLibrary(owner, 'import', given, provenance);
				expect(value?.written.length === given.length, `import of ${provenance.source_id}: ${error ?? JSON.stringify(value)}`);
				if (index === 0) {
					await local.getByTestId('library-note').filter({ hasText: 'another tab has your library open' }).waitFor();
					expect((await local.getByTestId('hide-library').count()) === 0, 'the reader took the library from its owner');
				}
			}
		} finally {
			await owner.close();
			await visitor.unrouteAll();
		}
		await row(local, 'fixture-question').getByRole('link', { name: NOT_REVIEWED }).waitFor();
		expect((await local.getByTestId('library-note').count()) === 0, 'the note about another tab is still shown');
	});

	await check('knowledge-library', 'entries of a library stand in the same lists, marked in text and in the accessible name; hiding them gives the first counts', async () => {
		await local.goto(`${new URL(local.url()).origin}${base}/knowledge`);
		await local.getByTestId('hide-library').waitFor({ timeout: 60_000 });
		expect((await storage(local)).includes('relate/wdm-library'), 'the library is not where the page looks for it');
		const together = await listed(local);
		const wanted = Object.fromEntries(Object.entries(counts).map(([t, n]) => [t, n + (LIBRARY_COUNTS[t] ?? 0)]));
		expect(sorted(together) === sorted(wanted), `with the library ${sorted(together)}, expected ${sorted(wanted)}`);
		await local.goto(`${new URL(local.url()).origin}${base}/knowledge?type=Claim`);
		await results(local).first().waitFor({ timeout: 60_000 });
		const mine = local.locator('li[data-origin=library]');
		expect((await mine.count()) === LIBRARY_COUNTS.Claim, `${await mine.count()} local claims`);
		expect((await mine.getByRole('link', { name: NOT_REVIEWED }).count()) === LIBRARY_COUNTS.Claim, 'a local claim’s link does not say it in its name');
		expect((await results(local).filter({ hasText: NOT_REVIEWED }).count()) === LIBRARY_COUNTS.Claim, 'a reviewed claim is marked');
		await row(local, 'fixture-sensitivity').getByRole('link').click();
		await entry(local, 'fixture-sensitivity').getByRole('heading', { level: 2, name: NOT_REVIEWED }).waitFor();
		const how = await local.getByTestId('provenance').innerText();
		expect(how.includes('fixture-model (openai)') && how.includes('fixture-checker (anthropic)'), `provenance: ${how}`);

		await local.goto(`${new URL(local.url()).origin}${base}/knowledge`);
		await local.getByRole('checkbox', { name: 'Hide the entries I imported' }).check();
		await local.waitForURL(/library=hide/);
		await local.waitForFunction((n) => document.querySelector('[data-testid=counts] [data-type=Claim] [data-testid=count]')?.textContent === String(n), counts.Claim);
		const hidden = await listed(local, '&library=hide');
		expect(sorted(hidden) === sorted(counts), `hidden ${sorted(hidden)}, manifest ${sorted(counts)}`);
		expect(await local.getByTestId('hide-library').isChecked(), 'the switch does not follow the address');
		await local.goto(`${new URL(local.url()).origin}${base}/knowledge?id=no-such-entry&library=hide`);
		const message = await local.getByTestId('unknown').textContent();
		expect(message.includes('no-such-entry') && message.includes('The entries you imported are hidden'), message);
		return `${Object.values(together).reduce((a, b) => a + b)} entries, ${Object.values(hidden).reduce((a, b) => a + b)} with the library hidden`;
	});

	await check('knowledge-library-links', 'a library entry links to the shared graph and back, and a reference that is missing is named', async () => {
		await visit(local, 'fixture-sensitivity');
		await group(local, 'Contrasts with').locator('li[data-entry="ar6-ecs"] a').click();
		await entry(local, 'ar6-ecs').waitFor();
		const back = group(local, 'These results contrast with it').locator('li[data-entry="fixture-sensitivity"]');
		expect((await back.getByRole('link', { name: NOT_REVIEWED }).count()) === 1, 'not marked beside the assessed value');
		expect((await entry(local, 'ar6-ecs').locator('dd[data-field=value]').textContent()).startsWith('3 °C'), 'the assessed value changed');
		await visit(local, 'fixture-dangling');
		const missing = await local.locator(`li[data-missing="${GONE}"]`).textContent();
		expect(/missing/.test(missing), missing);
		await visit(local, 'fixture-from-shared-source', '&store=library');
		const cited = await group(local, 'Sources').locator(`li[data-entry="${SHARED_SOURCE}"]`).textContent();
		expect(cited.includes('Results, p. 7'), cited);
		return missing;
	});

	await check('knowledge-library-failed', 'a library that cannot be opened says why, and opens on request once the cause is gone', async () => {
		await local.goto(`${new URL(local.url()).origin}${base}/`);
		// Something holds its files without the lock that says whose they are, in a worker as the engine would.
		await local.evaluate(async () => {
			const hold = async () => {
				const held = [];
				const take = async (directory) => {
					for await (const handle of directory.values()) held.push(...(handle.kind === 'file' ? [await handle.createSyncAccessHandle()] : await take(handle)));
					return [];
				};
				const root = await navigator.storage.getDirectory();
				await take(await (await root.getDirectoryHandle('relate')).getDirectoryHandle('wdm-library'));
				onmessage = () => {
					for (const handle of held) handle.close();
					postMessage('released');
				};
				postMessage(held.length);
			};
			globalThis.holder = new Worker(URL.createObjectURL(new Blob([`(${hold})()`], { type: 'text/javascript' })));
			await new Promise((resolve, reject) => {
				globalThis.holder.onmessage = ({ data }) => (data > 0 ? resolve() : reject(new Error('the library has no files')));
				globalThis.holder.onerror = reject;
			});
		});
		const other = await open('knowledge', { context: visitor });
		const note = other.getByTestId('library-note').filter({ hasText: 'could not be opened' });
		await note.waitFor({ timeout: 60_000 });
		const why = await note.textContent();
		const held = await other.evaluate(async () => (await navigator.locks.query()).held.map((lock) => lock.name));
		expect(!held.includes('wdm:store:library'), 'the tab keeps the name of a library it could not open');
		const again = other.getByRole('button', { name: /^Look/ });
		await again.press('Enter');
		await other.getByRole('button', { name: 'Looking…' }).waitFor();
		await other.getByRole('button', { name: 'Look again' }).waitFor({ timeout: 60_000 });
		expect((await focused(other)).text === 'Look again', 'focus left the button after a second failure');
		await local.evaluate(() => new Promise((resolve) => {
			globalThis.holder.onmessage = resolve;
			globalThis.holder.postMessage('release');
		}));
		await again.press('Enter');
		await other.getByTestId('hide-library').waitFor({ timeout: 30_000 });
		await other.waitForFunction(() => document.activeElement.dataset.testid === 'hide-library');
		await other.locator('li[data-entry="fixture-question"]').waitFor();
		await other.close();
		await waitForState(local, 'the library lock to be released', async () => {
			const { held } = await navigator.locks.query();
			return !held.some((lock) => lock.name === 'wdm:store:library');
		});
		await local.goto(`${new URL(local.url()).origin}${base}/knowledge`);
		await local.getByTestId('hide-library').waitFor({ timeout: 60_000 });
		return why.replace(/\s+/g, ' ').trim();
	});

	await check('knowledge-library-elsewhere', 'a second tab shows the shared graph, says why the library is missing, also when it looks again, and has it once it is free', async () => {
		const other = await open('knowledge', { context: visitor });
		const note = other.getByTestId('library-note').filter({ hasText: 'another tab has your library open' });
		await note.waitFor({ timeout: 60_000 });
		await other.getByTestId('questions').waitFor();
		await other.getByRole('button', { name: 'Look again' }).press('Enter');
		await other.waitForFunction(() => document.activeElement.textContent === 'Look again');
		expect((await note.count()) === 1 && (await other.getByTestId('hide-library').count()) === 0, 'the second tab took the library');
		await local.close();
		// Without a click: the tab was next in line. The focus was on the button that is gone.
		await other.getByTestId('hide-library').waitFor({ timeout: 30_000 });
		await other.waitForFunction(() => document.activeElement.dataset.testid === 'hide-library');
		await other.locator('li[data-entry="fixture-question"]').waitFor();
		await other.close();
	});

	await check('knowledge-library-deleted', 'a tab that waits for a library its owner deletes does not bring it back, and shows no control for one', async () => {
		const owner = await mountLibrary(await open(QUIET_PAGE, { context: visitor }), library);
		await waitForState(owner, 'the owner to open the library', async () => {
			const { library, openStore } = globalThis.__library;
			// openStore shares one opening in this tab, even while the last tab lets go.
			const store = await openStore('library');
			if (store.status === 'owned-elsewhere' || store.status === 'opening') return false;
			if (store.status !== 'ready') throw new Error(`Library ${store.status}. ${store.detail}`);
			const list = await library.list();
			if (!list.exists || !list.available) throw new Error(list.reason || 'The library to delete is missing');
			return true;
		}, { timeout: 60_000 });
		const other = await open('knowledge', { context: visitor });
		await other.getByTestId('library-note').waitFor({ timeout: 60_000 });
		const { error } = await callLibrary(owner, 'delete');
		expect(!error, error);
		await other.getByTestId('library-note').waitFor({ state: 'detached', timeout: 30_000 });
		await other.getByTestId('questions').waitFor();
		await other.reload();
		await other.getByTestId('questions').waitFor({ timeout: 60_000 });
		expect((await other.getByTestId('hide-library').count()) + (await other.getByTestId('library-note').count()) === 0, 'a library control is shown');
		const names = await storage(other);
		expect(!names.includes('relate/wdm-library'), `private storage holds: ${names}`);
	});
};
