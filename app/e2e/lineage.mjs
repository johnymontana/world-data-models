// Where a number comes from: the panel against the files of the build, what each
// page records, and the list of runs.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { waitForState } from './lib/wait.mjs';

/** Watch for a duplicate after the record appears, allowing another 1.5 s rest, search and write. */
const SETTLED = 4000;

export default async ({ appDir, check, expect, newContext, open }) => {
	const read = (path) => readFileSync(join(appDir, '..', path));
	const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
	const wasm = (crate) => readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', `${crate}.wasm`));
	/** From Cargo.toml, not from the index that the app reads. */
	const crateVersion = (crate) => (/^version\s*=\s*"([^"]+)"/m.exec(String(read(`crates/${crate}/Cargo.toml`))) ?? /\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(String(read('Cargo.toml'))))[1];
	const manifest = JSON.parse(read('packs/scenarios/manifest.json'));
	const runsOf = (page, handle) => page.evaluate(async (h) => (await globalThis.__wdm[h].runs.list()).runs, handle);
	const recorded = (page, handle, key, previous) => page.waitForFunction(([h, k, old]) => {
		const value = globalThis.__wdm?.[h]?.recorded();
		const id = (k ? value?.[k] : value)?.id;
		return id && id !== old ? id : null;
	}, [handle, key, previous], { timeout: 90_000 }).then((h) => h.jsonValue());
	// The registry can resolve an old id to a different run after deduplication.
	const stored = (page, handle, id) => waitForState(page, `${handle} run ${id} to be stored`, async ([h, i]) => {
		const run = await globalThis.__wdm[h].runs.get(i);
		return run?.id === i && run.stored;
	}, { arg: [handle, id] });
	/** To /runs without leaving the document, as a visitor does: the same tab keeps the store. */
	const toRuns = async (page) => {
		await page.getByRole('navigation').getByRole('link', { name: 'Runs', exact: true }).click();
		await page.getByRole('heading', { level: 1, name: 'Recorded runs' }).waitFor();
	};
	const rows = (page) => page.getByTestId('runs').locator('tbody tr');
	/** What a visitor reads in the element, hidden parts and attributes aside. */
	const textOf = (locator) => locator.evaluate((el) => el.innerText);

	const context = await newContext();
	const page = await open('fair', { context });
	let fairId;

	await check('lineage-fair', 'the panel of an edited scenario names the run, the edit, the module and the scenario pack as this build has them', async () => {
		const mark = page.getByTestId('recorded');
		await page.locator('[data-testid=recorded][data-stored=true]').waitFor({ timeout: 90_000 });
		const first = await mark.getAttribute('data-run');
		await page.getByTestId('scale-ch4').fill('0.5');
		await page.waitForFunction((id) => ![null, undefined, id].includes(document.querySelector('[data-testid=recorded]')?.dataset.run), first, { timeout: 60_000 });
		fairId = await mark.getAttribute('data-run');

		const panel = page.getByTestId('lineage');
		const summary = panel.locator('summary').first();
		await summary.focus();
		await page.keyboard.press('Enter');
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout: 60_000 });
		const is = async (id, want) => {
			const got = (await panel.getByTestId(id).first().textContent()).trim();
			expect(got === want, `${id}: panel "${got}", build "${want}"`);
		};
		await is('run-id', fairId);
		await is('trace-version', crateVersion('wdm-fair'));
		await is('trace-module', sha(wasm('wdm-fair')));
		await is('pack-name', 'scenarios');
		await is('pack-hash', sha(read('packs/scenarios/manifest.json')));
		await is('trace-inputs-hash', await page.evaluate(async (id) => (await globalThis.__wdm.runs.get(id)).inputsHash, fairId));
		const text = await textOf(panel);
		expect(/CH4 replaced, 2027 to \d+/.test(text), `the edit is not in words: ${text.slice(0, 600)}`);
		expect(text.includes('SSP2-4.5'), 'no scenario');
		const edit = await page.evaluate(async (id) => (await globalThis.__wdm.runs.get(id)).inputs.edits, fairId);
		expect(edit.length === 1 && edit[0].species === 'CH4', JSON.stringify(edit).slice(0, 200));
		expect(JSON.stringify(JSON.parse(await panel.getByTestId('trace-json').textContent()).edits) === JSON.stringify(edit), 'the JSON is not the run’s edits');
		return `run ${fairId}`;
	});

	await check('lineage-calibration', 'the same panel leads to the DOI of the calibration record and the licence its manifest states, and only to the files the run read', async () => {
		const panel = page.getByTestId('lineage');
		const file = manifest.files.find((f) => f.path === 'calibrated_constrained_parameters.csv');
		const entry = panel.locator('[data-file="calibrated_constrained_parameters.csv"]');
		expect(file.source.doi === '10.5281/zenodo.10566813' && file.licence.spdx === 'CC-BY-4.0', 'the manifest has changed: update this check');
		expect((await entry.locator(`a[href="https://doi.org/${file.source.doi}"]`).count()) === 1, 'no link to the DOI');
		const text = await textOf(entry);
		for (const want of [`doi:${file.source.doi}`, 'CC BY 4.0', file.sha256]) expect(text.includes(want), `no ${want} in: ${text}`);
		const shown = await panel.locator('[data-file]').evaluateAll((els) => els.map((e) => e.dataset.file));
		const want = manifest.files.filter((f) => !f.scenario || f.scenario === 'ssp245').map((f) => f.path);
		expect(shown.join() === want.join(), `${shown} against ${want}`);
		for (const f of manifest.files.filter((f) => want.includes(f.path))) expect((await panel.locator(`[data-file="${f.path}"] code`).last().textContent()) === f.sha256, `checksum of ${f.path}`);
	});

	await check('lineage-text', 'the panel reads as text: no icon or image, and every link and field has words', async () => {
		const panel = page.getByTestId('lineage');
		expect((await panel.locator('svg, img, canvas').count()) === 0, 'there is an image');
		const empty = await panel.locator('a, dt, dd, summary').evaluateAll((els) => els.filter((e) => !e.textContent.trim()).length);
		expect(empty === 0, `${empty} elements without text`);
		const lines = await panel.locator('dt').allTextContents();
		for (const label of ['Recorded', 'Scenario', 'Edit 1', 'Model', 'What the model is']) expect(lines.includes(label), `no "${label}" in ${lines}`);
		const entry = await textOf(panel.getByTestId('trace-entry'));
		expect(entry.startsWith('FaIR.') && entry.includes('The app follows FaIR 2.3.') && !entry.includes('FaIR v2.2'), entry);
	});

	await check('lineage-runs-open', 'the panel’s link opens the run on /runs by keyboard, with the focus on it', async () => {
		await page.getByTestId('lineage').getByRole('link', { name: 'Open it in the list of runs' }).focus();
		await page.keyboard.press('Enter');
		await page.locator(`[data-testid=opened][data-run="${fairId}"]`).waitFor({ timeout: 30_000 });
		await page.waitForFunction(() => document.activeElement?.id === 'open-run');
		const times = await rows(page).locator('th').allTextContents();
		expect(times.length === 2 && (await rows(page).first().getAttribute('data-run')) === fairId, `newest first: ${times}`);
		await page.locator('[data-testid=opened] [data-testid=trace][data-state=ready]').waitFor();
		const omitted = await textOf(page.getByTestId('not-recording'));
		expect(/degree days/i.test(omitted) && /live data/.test(omitted) && /extra runs/.test(omitted) && /comparisons and sensitivity/.test(omitted) && /FaIR/.test(omitted), omitted);
		expect(!/experiment|\byet\b/i.test(omitted), omitted);
	});

	await check('lineage-runs-pin', '/runs shows pin labels, asks before it removes a pinned run, and removes another at once, all by keyboard', async () => {
		const other = await rows(page).nth(1).getAttribute('data-run');
		await page.evaluate((id) => globalThis.__wdm.runs.setPin(id, { label: 'Half the methane' }), fairId);
		const row = page.locator(`[data-testid=runs] tr[data-run="${fairId}"]`);
		await row.getByTestId('pin-label').getByText('Half the methane').waitFor();
		await row.getByTestId('remove').focus();
		await page.keyboard.press('Enter');
		const dialog = page.getByRole('dialog');
		await dialog.waitFor();
		expect((await textOf(dialog)).includes('Half the methane'), 'the question does not name the run');
		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'hidden' });
		expect((await rows(page).count()) === 2, 'the run went without a confirmation');
		await page.locator(`[data-testid=runs] tr[data-run="${other}"]`).getByTestId('remove').focus();
		await page.keyboard.press('Enter');
		await page.waitForFunction(() => document.querySelectorAll('[data-testid=runs] tbody tr').length === 1);
		expect(await page.evaluate(() => document.activeElement?.tagName === 'H1'), 'the focus is lost');
		expect(/^Removed: /.test(await page.getByTestId('announcement').textContent()), 'nothing is announced');
	});

	await check('lineage-runs-export', 'a run is exported as JSON with its inputs, results to the last digit, and sources', async () => {
		const [download] = await Promise.all([page.waitForEvent('download'), rows(page).first().getByTestId('export').click()]);
		const file = JSON.parse(readFileSync(await download.path(), 'utf8'));
		const run = await page.evaluate((id) => globalThis.__wdm.runs.get(id), fairId);
		expect(download.suggestedFilename() === `run-${fairId}.json`, download.suggestedFilename());
		for (const key of ['id', 'inputsHash', 'inputs', 'summary', 'scenario', 'packs']) expect(JSON.stringify(file.run[key]) === JSON.stringify(run[key]), `${key} differs`);
		const [pack] = file.about.packs;
		expect(JSON.stringify(pack).includes('10.5281/zenodo.10566813'), 'no DOI of the calibration');
		// What restricts the data goes with it: the file's own marker, and the input that has no named licence.
		const entry = pack.files.find((f) => f.path === 'emissions_ssp245.csv');
		expect(manifest.files.find((f) => f.path === entry.path).licence_status === 'unresolved' && manifest.upstreams.gfed.licence.spdx === 'NOASSERTION', 'the manifest has changed: update this check');
		expect(entry.licence.spdx === 'CC-BY-SA-4.0' && entry.licence_status === 'unresolved', JSON.stringify(entry));
		expect(entry.upstream.includes('gfed') && pack.upstreams.gfed.licence.spdx === 'NOASSERTION', JSON.stringify(pack.upstreams?.gfed));
	});

	await check('lineage-runs-confirm', 'confirming removes the pinned run, and the page says that nothing is left', async () => {
		await rows(page).first().getByTestId('remove').click();
		await page.getByTestId('confirm-remove').click();
		await page.getByTestId('empty').waitFor();
		await page.getByTestId('open-error').waitFor();
		expect((await page.evaluate(async () => (await globalThis.__wdm.runs.list()).runs.length)) === 0, 'still in the store');
	});

	await check('lineage-fair-removed', 'back on /fair after its run was removed, the run on screen is recorded again', async () => {
		await page.getByRole('navigation').getByRole('link', { name: 'FaIR', exact: true }).click();
		await page.locator('[data-testid=recorded][data-stored=true]').waitFor({ timeout: 30_000 });
		const again = await page.getByTestId('recorded').getAttribute('data-run');
		expect(again !== fairId, 'the removed record is shown');
		const runs = await page.evaluate(async () => (await globalThis.__wdm.runs.list()).runs);
		expect(runs.length === 1 && runs[0].id === again && runs[0].inputs.edits[0].species === 'CH4', JSON.stringify(runs.map((r) => r.id)));
	});
	await context.close();

	await check('lineage-fair-once', 'loading /fair three times records its run once', async () => {
		const own = await newContext();
		const ids = new Set();
		for (let visit = 1; visit <= 3; visit += 1) {
			const p = await open('fair', { context: own });
			await p.locator('[data-testid=recorded][data-stored=true]').waitFor({ timeout: 90_000 });
			ids.add(await p.getByTestId('recorded').getAttribute('data-run'));
			const n = await p.evaluate(async () => (await globalThis.__wdm.runs.list()).runs.length);
			expect(n === 1, `${n} runs after visit ${visit}`);
			await p.close();
		}
		expect(ids.size === 1, [...ids].join());
		await own.close();
	});

	/** Twenty values, faster than a run, as a pointer drags. */
	const drag = (p, id, values) =>
		p.getByTestId(id).evaluate(async (el, all) => {
			for (const v of all) {
				el.value = String(v);
				el.dispatchEvent(new Event('input', { bubbles: true }));
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}, values);
	const twenty = (from, step) => Array.from({ length: 20 }, (_, i) => Number((from + i * step).toFixed(4)));

	/** One settled interaction adds one run; a drag through twenty values adds one. */
	const counts = async (path, handle, key, testid, one, many) => {
		const own = await newContext();
		const p = await open(path, { context: own });
		const initial = await recorded(p, handle, key);
		if (handle === 'energyBalance') await recorded(p, handle, 'sweep');
		const count = async () => (await runsOf(p, handle)).length;
		const before = await count();
		expect(before === (handle === 'energyBalance' ? 2 : 1), `${before} runs on load`);
		await p.waitForTimeout(SETTLED);
		expect((await count()) === before, 'the page recorded another run without an edit');
		await p.getByTestId(testid).fill(String(one));
		const changed = await recorded(p, handle, key, initial);
		await p.waitForTimeout(SETTLED);
		const settled = await count();
		await drag(p, testid, many);
		const id = await recorded(p, handle, key, changed);
		await p.waitForTimeout(SETTLED);
		const dragged = await count();
		expect(settled === before + 1, `one interaction: ${before} runs, then ${settled}`);
		expect(dragged === settled + 1, `a drag through ${many.length} values: ${settled} runs, then ${dragged}`);
		return { p, own, run: await p.evaluate(([h, i]) => globalThis.__wdm[h].runs.get(i), [handle, id]), note: `${before} on load, ${settled} after one change, ${dragged} after a drag` };
	};
	const ebm = await instantiate(wasm('wdm-ebm'));
	const same = (run, name, want) => {
		const got = run.summary.find((s) => s.name === name)?.value;
		expect(Object.is(got, want), `${name}: recorded ${got}, run again ${want}`);
	};
	const moduleIs = (run, crate) => expect(run.model.sha256 === sha(wasm(crate)) && run.model.version === crateVersion(crate), JSON.stringify(run.model));

	await check('lineage-budget', '/carbon-budget records one run for a settled sketch and one for a drag, and its budget leads to the packs', async () => {
		const { p, own, run, note } = await counts('carbon-budget', 'carbonBudget', undefined, 'net-zero', 2061, twenty(2062, 1));
		moduleIs(run, 'wdm-fair');
		expect(run.inputs.edits.length > 0 && run.scenario, 'the run has no edits or no scenario');
		// The page's peak is checked against a run of the module in carbon-budget.mjs; the record must hold the same numbers, for the same years.
		const peak = (q) => run.summary.find((s) => s.name === `peak warming 2027-2100 p${q}`).value.toFixed(2);
		const shown = await textOf(p.getByTestId('fair-peak'));
		expect(shown === peak(50), `median peak: recorded ${peak(50)}, page ${shown}`);
		const range = await textOf(p.getByTestId('fair-range'));
		expect(range === `${peak(17)} to ${peak(83)}`, `likely range: recorded ${peak(17)} to ${peak(83)}, page ${range}`);
		expect(run.inputs.sketch?.netZero === 2081 && run.inputs.sketch.shape === 'linear', `the sketch: ${JSON.stringify(run.inputs.sketch)}`);
		// The edits begin with the record of emissions, so the run leads to the pack that holds it, and to no other file of that pack.
		const fairPanel = p.getByTestId('lineage-fair');
		await fairPanel.locator('summary').first().click();
		await fairPanel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout: 30_000 });
		const history = fairPanel.locator('[data-pack=emissions-history]');
		expect((await history.getByTestId('pack-hash').textContent()) === sha(read('packs/emissions-history/manifest.json')), 'checksum of emissions-history');
		const files = await history.locator('[data-file]').evaluateAll((els) => els.map((e) => e.dataset.file));
		expect(files.join() === 'global.csv', `files of emissions-history: ${files}`);
		const panel = p.getByTestId('lineage-budget');
		await panel.locator('summary').first().click();
		await panel.locator('[data-pack=ar6-budgets]').waitFor();
		await panel.locator('[data-pack=emissions-history]').waitFor();
		expect((await panel.getByTestId('run-id').count()) === 0, 'arithmetic shown as a run');
		expect((await textOf(panel)).includes(sha(read('packs/ar6-budgets/manifest.json'))), 'no checksum of the budgets');
		await own.close();
		return `${note}; median peak ${shown} °C, ${range}`;
	});

	await check('lineage-latitude', '/energy-balance records one climate for a settled slider and one for a drag, and running it again in Node gives the same bits', async () => {
		const { p, own, run, note } = await counts('energy-balance', 'energyBalance', 'climate', 'solar', 1330.5, twenty(1331, 1));
		moduleIs(run, 'wdm-ebm');
		const { params, start } = run.inputs;
		expect(params.solarConstant === 1350, `the record is of ${params.solarConstant}, not of the last value`);
		// The way there, in the steps of passage.ts, is repeated in recorded-runs.test.ts; here the end state must be the page's.
		const climate = await p.evaluate(() => globalThis.__wdm.energyBalance.climate().globalMean);
		same(run, 'global mean temperature', climate);
		const sweep = await p.evaluate(async () => globalThis.__wdm.energyBalance.recorded().sweep);
		const { run: _kind, ...request } = sweep.inputs;
		const again = ebm.sweep(request);
		same(sweep, 'global mean at the turn', again.out.globalMean.at(-1));
		again.tippings.forEach((t, i) => same(sweep, `tipping point ${i + 1}, way ${t.leg}, ${t.from} to ${t.to}`, t.at));
		const panel = p.getByTestId('lineage-climate');
		await panel.locator('summary').first().click();
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout: 30_000 });
		const differs = await textOf(panel.getByTestId('trace-differs'));
		expect(/climlab 0\.9\.2/.test(differs) && /diffusion/.test(differs) && /Myhre/.test(differs), `what ran is not told from the published model: ${differs}`);
		// "Carry on" and a named start are both written down.
		expect(start.reference || start.temperature?.length === 180, JSON.stringify(start).slice(0, 100));
		await own.close();
		return note;
	});

	await check('lineage-two-layer', '/two-layer records one run for a settled slider and one for a drag, and running it again in Node gives the same bits', async () => {
		const { own, run, note } = await counts('two-layer', 'twoLayer', undefined, 'feedback', 1.05, twenty(1.06, 0.01));
		moduleIs(run, 'wdm-ebm');
		const { params, doublingForcing, forcing } = run.inputs;
		expect(forcing.kind === 'step' && params.feedback === 1.25, JSON.stringify(run.inputs));
		const again = ebm.twoLayer({ params, doublingForcing, forcing: new Float64Array(forcing.years + 1).fill(forcing.level) });
		same(run, 'climate sensitivity (ECS)', again.ecs);
		same(run, 'transient response (TCR)', again.tcr);
		same(run, `surface temperature change since year 0, year ${forcing.years}`, again.surface.at(-1));
		same(run, `deep-ocean temperature change since year 0, year ${forcing.years}`, again.deep.at(-1));
		await own.close();
		return note;
	});

	await check('lineage-two-layer-baselines', 'Runs and the exported file distinguish late-century warming from changes since year 1750', async () => {
		const own = await newContext();
		const p = await open('two-layer', { context: own });
		await p.getByTestId('scenario-fair').check();
		await p.waitForFunction(() => {
			const record = globalThis.__wdm?.twoLayer?.recorded();
			return record?.stored && record.inputs.forcing.kind === 'fair';
		}, undefined, { timeout: 90_000 });
		const run = await p.evaluate(() => globalThis.__wdm.twoLayer.recorded());
		await toRuns(p);
		const row = p.locator(`[data-testid=runs] tr[data-run="${run.id}"]`);
		await row.getByTestId('open').click();
		const names = [
			'warming 2081–2100 relative to the 1850–1900 mean',
			'surface temperature change since year 1750, year 2300',
			'deep-ocean temperature change since year 1750, year 2300'
		];
		const table = p.getByTestId('results');
		await table.waitFor();
		const shown = await table.locator('tbody th').allTextContents();
		const [download] = await Promise.all([p.waitForEvent('download'), row.getByTestId('export').click()]);
		const saved = JSON.parse(readFileSync(await download.path(), 'utf8')).run;
		expect(saved.id === run.id && saved.inputsHash === run.inputsHash, 'the export changed the run or its inputs');
		for (const name of names) {
			expect(shown.includes(name), `missing reference in results: ${name}`);
			const original = run.summary.find((s) => s.name === name);
			expect(original && original.unit === '°C', name);
			same(saved, name, original.value);
		}
		await own.close();
	});

	await check('lineage-observations', '/observations records its FaIR run once, and a second visit adds none', async () => {
		const own = await newContext();
		const p = await open('observations', { context: own });
		const id = await recorded(p, 'observations');
		await p.waitForTimeout(SETTLED);
		const first = await runsOf(p, 'observations');
		expect(first.length === 1 && first[0].id === id && first[0].stored, `${first.length} runs`);
		expect(first[0].summary.length < 50, `${first[0].summary.length} results: the time series was stored`);
		await toRuns(p);
		await p.goBack();
		expect((await recorded(p, 'observations')) === id, 'the second visit has another record');
		await p.waitForTimeout(SETTLED);
		expect((await runsOf(p, 'observations')).length === 1, 'the second visit recorded again');
		await own.close();
	});

	await check('lineage-runs-other-tab', 'with the store owned by another tab, /runs says so and lists the runs that wait', async () => {
		const own = await newContext();
		const owner = await open('runs', { context: own });
		await owner.getByTestId('empty').waitFor({ timeout: 60_000 });
		const second = await open('two-layer', { context: own });
		const id = await recorded(second, 'twoLayer');
		await toRuns(second);
		await second.getByTestId('unavailable').waitFor({ timeout: 30_000 });
		const text = await textOf(second.getByTestId('unavailable'));
		expect(/another tab/.test(text), text);
		expect((await rows(second).count()) === 1 && (await rows(second).first().getAttribute('data-run')) === id, 'the waiting run is not listed');
		expect(/not stored yet/.test(await rows(second).first().textContent()), 'it does not say that the run waits');
		await owner.close();
		await second.locator(`[data-testid=runs] tr[data-run="${id}"][data-stored=true]`).waitFor({ timeout: 30_000 });
		expect((await second.getByTestId('unavailable').count()) === 0, 'the notice stays');
		await own.close();
		return text.slice(0, 120);
	});

	await check('lineage-runs-owner-closes', 'a tab with nothing of its own lists the runs, and opens the one asked for, once the owner has closed or is asked to hand over', async () => {
		const own = await newContext();
		const owner = await open('two-layer', { context: own });
		const id = await recorded(owner, 'twoLayer');
		await stored(owner, 'twoLayer', id);
		const [waits, asks] = [await open(`runs#${id}`, { context: own }), await open('runs', { context: own })];
		for (const p of [waits, asks]) await p.getByTestId('unavailable').waitFor({ timeout: 60_000 });
		await waits.getByTestId('open-error').waitFor();
		await asks.getByTestId('take-over').click();
		const row = `[data-testid=runs] tr[data-run="${id}"][data-stored=true]`;
		await asks.locator(row).waitFor({ timeout: 30_000 });
		expect((await asks.getByTestId('unavailable').count()) === 0, 'the notice stays after taking over');
		await asks.close();
		await owner.close();
		await waits.locator(row).waitFor({ timeout: 30_000 });
		await waits.locator(`[data-testid=opened][data-run="${id}"]`).waitFor({ timeout: 30_000 });
		expect((await waits.getByTestId('unavailable').count()) === 0 && (await waits.getByTestId('open-error').count()) === 0, 'the notice stays');
		await own.close();
	});

	await check('lineage-two-tabs', 'the same run made in two tabs is one record once the second tab can look, and its panel follows', async () => {
		const own = await newContext();
		const owner = await open('observations', { context: own });
		const id = await recorded(owner, 'observations');
		await stored(owner, 'observations', id);
		const second = await open('observations', { context: own });
		const waiting = await recorded(second, 'observations');
		expect(waiting !== id, 'the second tab read the store of the first');
		await owner.close();
		await second.waitForFunction((i) => globalThis.__wdm?.observations?.recorded()?.id === i, id, { timeout: 30_000 });
		const runs = await runsOf(second, 'observations');
		expect(runs.length === 1 && runs[0].id === id && runs[0].stored, JSON.stringify(runs.map((r) => [r.id, r.stored])));
		await own.close();
	});

	await check('lineage-runs-filter', 'the list is filtered by scenario and by model', async () => {
		const own = await newContext();
		const p = await open('two-layer', { context: own });
		await recorded(p, 'twoLayer');
		await p.getByTestId('scenario-fair').check();
		await p.waitForFunction(() => globalThis.__wdm?.twoLayer?.recorded()?.scenario, null, { timeout: 90_000 });
		// Both runs so far are two-layer runs. Add a FaIR run that the model filter must remove.
		await p.getByRole('navigation').getByRole('link', { name: 'Observations', exact: true }).click();
		const observed = await recorded(p, 'observations');
		await toRuns(p);
		await p.waitForFunction(() => document.querySelectorAll('[data-testid=runs] tbody tr').length >= 2);
		const all = await rows(p).count();
		const options = await p.getByTestId('filter-scenario').locator('option').evaluateAll((o) => o.map((e) => e.value));
		await p.getByTestId('filter-scenario').selectOption(options[1]);
		await p.waitForFunction((n) => document.querySelectorAll('[data-testid=runs] tbody tr').length < n, all);
		const left = await rows(p).locator('td:nth-child(3)').allTextContents();
		expect(left.length > 0 && left.every((t) => t !== 'none'), left.join());
		await p.getByTestId('filter-scenario').selectOption('');
		await p.waitForFunction((n) => document.querySelectorAll('[data-testid=runs] tbody tr').length === n, all);
		const fairRow = p.locator(`[data-testid=runs] tr[data-run="${observed}"]`);
		await fairRow.waitFor();
		await p.getByTestId('filter-model').selectOption('two-layer-ebm');
		await fairRow.waitFor({ state: 'detached' });
		const models = await rows(p).locator('td:nth-child(2)').allTextContents();
		expect(models.length > 0 && models.every((t) => t.startsWith('Two-layer')), models.join());
		await p.setViewportSize({ width: 375, height: 800 });
		await rows(p).first().getByTestId('open').click();
		await p.locator('[data-testid=opened] [data-testid=trace][data-state=ready]').waitFor({ timeout: 30_000 });
		const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
		expect(over <= 0, `${over} px wider than a phone`);
		await own.close();
		return `${all} runs, ${left.length} of ${options[1]}`;
	});

	await check('lineage-kaya', '/kaya leads to its packs, those of the section on emissions by gas included, without a run and without the graph engine', async () => {
		const own = await newContext();
		const p = await open('kaya', { context: own });
		let engine = false;
		p.on('request', (r) => (engine ||= /relate.*\.wasm/.test(r.url())));
		const panel = p.getByTestId('lineage');
		await panel.locator('summary').first().click();
		for (const name of ['emissions-history', 'ar6-budgets']) {
			const pack = panel.locator(`[data-pack="${name}"]`);
			await pack.waitFor({ timeout: 30_000 });
			expect((await pack.getByTestId('pack-hash').textContent()) === sha(read(`packs/${name}/manifest.json`)), `checksum of ${name}`);
		}
		await p.getByText(/^Show emissions by gas for/).click();
		const gases = p.getByTestId('lineage-gases');
		await gases.locator('summary').first().click();
		const pack = gases.locator('[data-pack="emissions-by-gas"]');
		await pack.waitFor({ timeout: 30_000 });
		expect((await pack.getByTestId('pack-hash').textContent()) === sha(read('packs/emissions-by-gas/manifest.json')), 'checksum of emissions-by-gas');
		expect(/non-commercial/.test(await textOf(pack)), 'the pack’s restriction is not shown');
		expect((await panel.getByTestId('run-id').count()) === 0 && (await gases.getByTestId('run-id').count()) === 0 && !engine, 'a run or the engine');
		await own.close();
	});
};
