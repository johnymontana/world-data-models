// The experiments against direct runs of the same WebAssembly modules under
// Node, the packs and the entries of the knowledge graph. The measure of fit, the
// medians and the differences are written out here again, apart from the app's code.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate as instantiateEbm } from '../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { instantiate as instantiateFair } from '../../crates/wdm-fair/js/wdm-fair.mjs';

const DOUBLING = 3.93;
/** Aerosols act on radiation and on clouds. */
const AEROSOL_SPECIES = ['Aerosol-radiation interactions', 'Aerosol-cloud interactions'];
const SENSITIVITY = 'how-sensitive-is-the-climate';
const CARBON = 'how-much-carbon-is-left';
const AEROSOLS = 'how-much-warming-do-aerosols-hide';
const number = (text) => Number(text.replaceAll(/[,%\s]/g, '').replace('−', '-'));
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const rms = (values) => Math.sqrt(mean(values.map((v) => v * v)));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const percentile = (values, p) => {
	const sorted = [...values].sort((a, b) => a - b);
	const h = ((sorted.length - 1) * p) / 100;
	const low = Math.floor(h);
	return sorted[low] + (h - low) * (sorted[Math.ceil(h)] - sorted[low]);
};

/** FaIR as the page runs it. `edit(table, at)` changes emissions in place; `at(species, year)` is an index. */
async function fairRunner(appDir) {
	const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
	const module = await instantiateFair(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm')));
	const ensemble = module.createEnsemble(pack('species_configs_properties.csv'), pack('calibrated_constrained_parameters.csv'));
	const width = ensemble.species.length;
	const at = (species, year) => (year - 1750) * width + ensemble.speciesIndex(species);
	return (id, edit) => {
		const input = ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack(`emissions_${id}.csv`)], forcing: pack('forcing_solar_volcanic.csv') });
		if (edit) input.editEmissions((table) => edit(table, at));
		const emissions = input.emissions().slice();
		const out = ensemble.run(input, { speciesForcing: true, species: AEROSOL_SPECIES });
		input.free();
		const members = range(0, out.members - 1);
		/** Member by year start, above the member's own 1850–1900. */
		const warming = members.map((m) => {
			const raw = range(1750, 2300).map((y) => out.temperature[(m * out.timebounds + y - 1750) * out.layers]);
			const base = mean(range(1850, 1900).map((y) => (raw[y - 1750] + raw[y - 1749]) / 2));
			return raw.map((v) => v - base);
		});
		return {
			out,
			warming,
			median: (y) => percentile(warming.map((w) => w[y - 1750]), 50),
			co2: (y) => emissions[at('CO2 FFI', y)] + emissions[at('CO2 AFOLU', y)],
			emission: (species, y) => emissions[at(species, y)]
		};
	};
}

/** year -> value, complete years only. */
const series = (appDir, id) =>
	new Map(
		readFileSync(join(appDir, '..', 'packs', 'observations', 'data', `${id}.csv`), 'utf8')
			.trim()
			.split(/\r?\n/)
			.map((line) => line.split(','))
			.filter((cells) => cells.includes('complete'))
			.map((cells) => [Number(cells[0]), Number(cells[1])])
	);

export default async ({ appDir, check, expect, newContext, open }) => {
	const fair = await fairRunner(appDir);
	const ebm = await instantiateEbm(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-ebm.wasm')));
	const entriesDir = join(appDir, '..', 'knowledge', 'entries');
	const entry = (dir, id) => JSON.parse(readFileSync(join(entriesDir, dir, `${id}.json`), 'utf8'));
	const experiments = readdirSync(join(entriesDir, 'experiments')).map((file) => entry('experiments', file.replace(/\.json$/, '')));
	const slug = (e) => e.id.replace(/^experiment-/, '');

	const shown = async (page, id) => number(await page.getByTestId(id).first().textContent());
	const equal = (got, want, digits, what) => expect(got === Number(want.toFixed(digits)), `${what}: page ${got}, direct ${want}`);
	const near = (got, want, tolerance, what) => expect(Math.abs(got - want) <= tolerance, `${what}: page ${got}, direct ${want}`);
	const slide = (page, id, value) => page.getByTestId(id).fill(String(value));
	/** What every chart on a page must have. Returns how many there are. */
	async function charts(page) {
		const figures = page.locator('figure');
		const count = await figures.count();
		for (let i = 0; i < count; i += 1) {
			const figure = figures.nth(i);
			const name = await figure.locator('figcaption').textContent();
			await figure.locator('[role=img]').first().waitFor();
			const label = await figure.locator('[role=img]').first().getAttribute('aria-label');
			expect(label.length > name.length + 20, `${name}: no description`);
			await figure.getByText('Data table', { exact: true }).click();
			// The table is built when it is opened, and allTextContents does not wait.
			await figure.locator('tbody td').first().waitFor({ timeout: 10_000 }).catch(() => {});
			const cells = await figure.locator('tbody td').allTextContents();
			expect(cells.length > 0, `${name}: an empty data table`);
			expect(!/NaN|undefined/.test(cells.join() + label), `${name}: NaN in the table or the description`);
			await figure.getByText('Data table', { exact: true }).click();
		}
		return count;
	}
	/** Every control can be found by its label, reached with the keyboard and moved with it. */
	async function keyboard(page) {
		const controls = page.locator('main').locator('input, select');
		const count = await controls.count();
		expect(count > 0, 'no controls');
		const names = [];
		for (let i = 0; i < count; i += 1) {
			const control = controls.nth(i);
			const [type, name] = await control.evaluate((el) => [el.type, el.labels?.[0]?.innerText.trim() ?? '']);
			expect(name.length > 3, `a ${type} without a label`);
			const state = () => control.evaluate((el) => (el.type === 'checkbox' ? String(el.checked) : el.value));
			const before = await state();
			await control.focus();
			expect(await control.evaluate((el) => el === document.activeElement), `${name} cannot have the focus`);
			const [there, back] = type === 'checkbox' ? [' ', ' '] : type === 'range' ? ['ArrowRight', 'ArrowLeft'] : ['ArrowDown', 'ArrowUp'];
			await page.keyboard.press(there);
			if ((await state()) === before) await page.keyboard.press(back);
			expect((await state()) !== before, `${name} does not answer to the keyboard`);
			if (type === 'range') expect((await control.getAttribute('aria-valuetext')).length > 0, `${name} says no value`);
			names.push(name.split('\n')[0]);
		}
		return names;
	}

	const list = await open('experiments');
	await check('experiments-list', 'the list has every experiment in the knowledge graph, starts no engine, and leads to each page', async () => {
		const links = list.getByTestId('experiments').getByRole('link');
		await links.first().waitFor();
		const names = await links.allTextContents();
		expect(names.sort().join('|') === experiments.map((e) => e.name).sort().join('|'), names.join('|'));
		const loaded = await list.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.endsWith('.wasm') || n.includes('/packs/')));
		expect(loaded.length === 0, `the list loads ${loaded}`);
		for (const e of experiments) {
			await links.filter({ hasText: e.name }).click();
			await list.waitForFunction((title) => document.title === title, `${e.name} · World data models`);
			expect((await list.getByRole('heading', { level: 1 }).allTextContents()).join() === e.name, `${e.name}: the main heading`);
			const nav = list.getByRole('navigation', { name: 'Pages' });
			expect((await nav.getByRole('link', { name: 'Experiments' }).getAttribute('aria-current')) === 'true', 'the navigation does not show where the page belongs');
			await nav.getByRole('link', { name: 'Experiments' }).click();
			await list.waitForFunction(() => document.title === 'Experiments · World data models');
		}
		return names.join(', ');
	});

	// ---- what every experiment has ----
	const pages = {};
	for (const e of experiments) {
		// Opened by its own address, as from a bookmark.
		const page = (pages[slug(e)] = await open(`experiments/${slug(e)}`));
		await check(`experiments-evidence-${slug(e)}`, 'claims with source and date, their Cypher and what the model leaves out equal the entries', async () => {
			await page.locator('[data-testid=evidence][data-state=ready]').waitFor({ timeout: 90_000 });
			const claims = await page.getByTestId('claims').locator('> li').evaluateAll((items) => items.map((li) => ({ id: li.dataset.claim, text: li.innerText, as_of: li.querySelector('time').textContent, links: [...li.querySelectorAll('a')].map((a) => a.getAttribute('href')) })));
			expect(claims.map((c) => c.id).join() === [...e.shows].sort().join(), claims.map((c) => c.id).join());
			for (const c of claims) {
				const want = entry('claims', c.id);
				expect(c.text.includes(want.statement), `${c.id}: the statement`);
				expect(c.as_of === want.as_of, `${c.id}: as of ${c.as_of}, entry ${want.as_of}`);
				for (const { source } of want.supported_by) {
					const s = entry('sources', source);
					expect(c.text.includes(s.title), `${c.id}: no "${s.title}"`);
					if (s.url) expect(c.links.includes(s.url), `${c.id}: no link to ${s.url}`);
				}
			}
			expect((await page.getByTestId('evidence').innerText()).includes(entry('open-questions', e.addresses).question), 'the question is not shown');
			const uses = await page.getByTestId('uses').locator('[data-use]').evaluateAll((items) => items.map((i) => i.dataset.use));
			expect(uses.sort().join() === [...e.uses_models, ...(e.uses_scenarios ?? []), ...(e.uses_datasets ?? [])].sort().join(), uses.join());
			const left = await page.getByTestId('leaves-out').getByRole('listitem').allTextContents();
			expect(left.join('|') === e.leaves_out.join('|') && left.length >= 3, 'the list of what is left out');
			return `${claims.length} claims, ${left.length} things left out`;
		});
	}

	await check('experiments-cypher', 'both queries printed on a page run on the Stores page and find what the entry names', async () => {
		const [e] = experiments;
		const printed = await Promise.all(['claims-query', 'links-query'].map((id) => pages[slug(e)].getByTestId(id).textContent()));
		const consoleUrl = await pages[slug(e)].getByTestId('evidence').getByText('Stores page', { exact: true }).evaluate((a) => a.href);
		expect(consoleUrl === new URL('stores', list.url()).href, `the queries link to ${consoleUrl}`);
		await list.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Stores' }).click();
		await list.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 90_000 });
		const supports = e.shows.flatMap((id) => entry('claims', id).supported_by.map(({ source }) => `${id} ${source}`));
		const links = [e.addresses, ...e.uses_models, ...(e.uses_scenarios ?? []), ...(e.uses_datasets ?? [])];
		for (const [query, want] of [[printed[0], supports.length], [printed[1], links.length]]) {
			await list.getByTestId('cypher').fill(query.replace('$experiment', `'${e.id}'`));
			await list.getByTestId('run').click();
			await list.getByTestId('query-summary').filter({ hasText: `${want} row(s)` }).waitFor({ timeout: 20_000 });
		}
		return `${supports.length} claims with a source, ${links.length} links`;
	});

	// ---- sensitivity ----
	const sensitivity = pages[SENSITIVITY];
	const choose = async (ecs, factor) => {
		await slide(sensitivity, 'ecs', ecs);
		await slide(sensitivity, 'aerosol', factor);
		await sensitivity.waitForFunction(([e, f]) => { const c = globalThis.__wdm?.sensitivity?.chosen(); return c?.ecs === e && c.factor === f; }, [ecs, factor]);
	};

	await check('experiments-description', 'the chart describes the chosen run, close pairs and record before and after moving the sliders', async () => {
		const title = 'Your pair, every close pair, and the record';
		const figure = sensitivity.locator('figure').filter({ has: sensitivity.getByText(title, { exact: true }) });
		await sensitivity.getByTestId('verdict').waitFor({ timeout: 90_000 });
		const describe = async () => {
			const { ecs, factor, first, last, low, high, from, to } = await sensitivity.evaluate(() => {
				const { chosen, results } = globalThis.__wdm.sensitivity;
				const { ecs, factor, warming } = chosen();
				const { start, close, record } = results();
				const ends = close.map((p) => p.warming[2100 - start]);
				const observed = record.mean.rows.filter((r) => r.complete);
				return { ecs, factor, first: warming[1850 - start], last: warming[2100 - start], low: Math.min(...ends), high: Math.max(...ends), from: observed[0], to: observed.at(-1) };
			});
			const label = await figure.locator('[role=img]').first().getAttribute('aria-label');
			const text = await figure.locator('p.visually-hidden').textContent();
			expect(label.includes(text) && !/the median/i.test(label) && text.includes('Your pair'), label);
			const temperature = (v) => `${v.toFixed(2).replace('-', '−')} °C`;
			const pair = `${temperature(first)} in 1850 to ${temperature(last)} in 2100`;
			expect(text.includes(`sensitivity ${temperature(ecs)}`) && text.includes(`aerosol factor ${factor.toFixed(1)}`) && text.includes(pair), text);
			expect(text.includes(`In 2100 the close pairs range from ${temperature(low)} to ${temperature(high)}`), text);
			expect(text.includes(`record goes from ${temperature(from.value)} in ${from.year} to ${temperature(to.value)} in ${to.year}`), text);
			return pair;
		};
		const initial = await describe();
		await choose(5, 1.6);
		const edited = await describe();
		expect(edited !== initial, 'the endpoints did not change');
		return `${initial}, then ${edited}`;
	});

	// Leave while either of the two inputs is outstanding. When FaIR answers
	// first, aborting its request alone cannot prevent the two-layer calls.
	for (const [id, file, answered] of [
		['cancel', 'scenarios/emissions_ssp245.csv', false],
		['late-record', 'observations/data/temperature-igcc.csv', true]
	]) {
		await check(`experiments-${id}`, `leaving while waiting for ${file} stops the experiment and returning gives the full result`, async () => {
			const context = await newContext();
			try {
				await context.addInitScript(() => {
					const log = (globalThis.__experiment = { runs: [], layers: 0 });
					// Observe replies before the service registers onmessage. Its promise
					// callbacks may send all 38 two-layer calls before a later listener runs.
					globalThis.Worker = class extends Worker {
						constructor(...args) {
							super(...args);
							this.runs = new Map();
							this.addEventListener('message', ({ data }) => {
								const run = this.runs.get(data?.id);
								if (run) {
									run.ok = data.ok;
									run.layersBefore = log.layers;
								}
							});
						}
						postMessage(message, ...rest) {
							super.postMessage(message, ...rest);
							if (message?.type === 'call' && message.op === 'run' && message.args?.scenario === 'ssp245') {
								const run = { id: message.id, cancelled: false, ok: null };
								this.runs.set(message.id, run);
								log.runs.push(run);
							} else if (message?.type === 'cancel') {
								const run = this.runs.get(message.id);
								if (run) run.cancelled = true;
							} else if (message?.op === 'twoLayer') log.layers += 1;
						}
					};
					new MutationObserver(() => {
						const alert = document.querySelector('main [role=alert]');
						if (alert) log.error = alert.textContent || 'empty alert';
					}).observe(document, { childList: true, subtree: true });
				});
				const page = await open('experiments', { context });
				const link = page.getByTestId('experiments').getByRole('link', { name: experiments.find((e) => slug(e) === SENSITIVITY).name });
				let held;
				await context.route(`**/model-packs/${file}`, (route) => {
					held = route;
					return page.evaluate(() => { globalThis.__experiment.waiting = true; });
				}, { times: 1 });
				await link.click();
				await page.waitForFunction((answered) => {
					const { runs, waiting } = globalThis.__experiment;
					return waiting && runs.length && (!answered || runs[0].ok) && globalThis.__wdm?.sensitivity;
				}, answered, { timeout: 90_000 });
				await page.getByRole('link', { name: 'All experiments' }).click();
				await link.waitFor();
				const left = await page.evaluate(() => globalThis.__experiment);
				expect(left.runs.length === 1 && left.layers === 0 && !left.error, JSON.stringify(left));
				const [first] = left.runs;
				expect(answered ? first.ok : first.ok === null && first.cancelled, JSON.stringify(first));
				await held.continue();
				if (answered) await (await held.request().response()).finished();
				await link.click();
				await page.getByTestId('verdict').waitFor({ timeout: 90_000 });
				const back = await page.evaluate(() => ({ ...globalThis.__experiment, pairs: globalThis.__wdm.sensitivity.results().pairs.length }));
				expect(back.runs.length === 2 && back.runs[1].ok && back.runs[1].layersBefore === 0, JSON.stringify(back));
				expect(back.layers === 38 && back.pairs === 399 && !back.error, JSON.stringify(back));
				return `${answered ? 'record released' : 'FaIR cancelled'}, ${back.layers} two-layer runs for ${back.pairs} pairs on return`;
			} finally {
				await context.close();
			}
		});
	}

	await check('experiments-fit', 'the error, the spread and the verdict equal a separate calculation from the observations files and the two modules', async () => {
		const { out } = fair('ssp245');
		const byYear = (pick) => Float64Array.from(range(0, out.timebounds - 1), (t) => percentile(range(0, out.members - 1).map((m) => pick(m, t)), 50));
		const total = byYear((m, t) => out.forcingSum[m * out.timebounds + t]);
		const aerosol = byYear((m, t) => {
			const i = (m * out.timebounds + t) * AEROSOL_SPECIES.length;
			return out.speciesForcing[i] + out.speciesForcing[i + 1];
		});
		const igcc = series(appDir, 'temperature-igcc');
		const over = (s, a, b) => (range(a, b).every((y) => s.has(y)) ? mean(range(a, b).map((y) => s.get(y))) : null);
		const last = Math.max(...igcc.keys());
		const decades = range(0, Math.floor((last - 1849) / 10) - 1).map((k) => [last - 10 * k - 9, last - 10 * k]);
		const zero = over(igcc, 1850, 1900);
		const observed = decades.map(([a, b]) => over(igcc, a, b) - zero);
		const pinned = over(igcc, 1981, 2010) - zero;
		const hadcrut = series(appDir, 'temperature-hadcrut5');
		const offsets = [[hadcrut, -over(hadcrut, 1850, 1900)], ...['era5', 'jma'].map((n) => series(appDir, `temperature-${n}`)).map((s) => [s, pinned - over(s, 1981, 2010)])];
		const spreads = decades.flatMap(([a, b]) => {
			const values = offsets.flatMap(([s, offset]) => (over(s, a, b) === null ? [] : [over(s, a, b) + offset]));
			return values.length > 1 ? [Math.max(...values) - Math.min(...values)] : [];
		});
		const spread = rms(spreads);
		const model = (ecs, factor) => {
			const { surface, tcr } = ebm.twoLayer({ params: { feedback: DOUBLING / ecs }, forcing: total.map((f, t) => f + (factor - 1) * aerosol[t]), doublingForcing: DOUBLING });
			const year = (y) => (surface[y - 1750] + surface[y - 1749]) / 2;
			const from = mean(range(1850, 1900).map(year));
			const at = (a, b) => mean(range(a, b).map(year)) - from;
			return { ecs, factor, tcr, error: rms(decades.map(([a, b], i) => at(a, b) - observed[i])), now: at(...decades[0]), late: at(2081, 2100) };
		};
		const grid = range(0, 18).flatMap((i) => range(0, 20).map((j) => model(1.5 + i / 4, j / 10)));
		const best = Math.min(...grid.map((p) => p.error));
		const close = grid.filter((p) => p.error <= best + spread);

		await sensitivity.getByTestId('verdict').waitFor({ timeout: 90_000 });
		const compared = [];
		for (const [ecs, factor] of [[3, 1], [2, 0.4], [5, 1.6], [5.5, 0.3], [1.5, 2]]) {
			await choose(ecs, factor);
			const want = grid.find((p) => p.ecs === ecs && Math.abs(p.factor - factor) < 1e-9);
			const what = `${ecs} °C, ×${factor}`;
			equal(await shown(sensitivity, 'error'), want.error, 2, `${what}, error`);
			equal(await shown(sensitivity, 'now'), want.now, 2, `${what}, last ten years`);
			equal(await shown(sensitivity, 'late'), want.late, 2, `${what}, 2081–2100`);
			equal(await shown(sensitivity, 'tcr'), want.tcr, 2, `${what}, TCR`);
			const verdict = await sensitivity.getByTestId('verdict').getAttribute('data-close');
			expect(verdict === String(close.includes(want)), `${what}: ${verdict}`);
			compared.push(`${what}: ${want.error.toFixed(2)} ${verdict === 'true' ? 'close' : 'not close'}`);
		}
		expect(compared.some((c) => c.endsWith('not close')) && compared.some((c) => !c.endsWith('not close')), 'the pairs compared are all alike');
		equal(await shown(sensitivity, 'spread'), spread, 2, 'spread');
		equal(await shown(sensitivity, 'best-error'), best, 2, 'best error');
		equal(await shown(sensitivity, 'now-observed'), observed[0], 2, 'record, last ten years');
		const ends = (key) => [Math.min(...close.map((p) => p[key])), Math.max(...close.map((p) => p[key]))];
		equal(await shown(sensitivity, 'close-ecs-low'), ends('ecs')[0], 2, 'least sensitive close pair');
		equal(await shown(sensitivity, 'close-ecs-high'), ends('ecs')[1], 2, 'most sensitive close pair');
		equal(await shown(sensitivity, 'late-low'), ends('late')[0], 2, 'least warming of the close pairs');
		equal(await shown(sensitivity, 'late-high'), ends('late')[1], 2, 'most warming of the close pairs');
		expect((await sensitivity.getByTestId('finding').textContent()).trim().startsWith(`${close.length} of 399 pairs are close`), 'the number of close pairs');
		for (const [button, ecs] of [['pick-low', ends('ecs')[0]], ['pick-high', ends('ecs')[1]]]) {
			await sensitivity.getByTestId(button).click();
			expect((await sensitivity.getByTestId('ecs').inputValue()) === String(ecs), `${button} does not move the slider`);
			expect((await sensitivity.getByTestId('verdict').getAttribute('data-close')) === 'true', `${button} picks a pair that is not close`);
		}
		return `${compared.join('; ')}; spread ${spread.toFixed(3)}, ${close.length} close, 2081–2100 ${ends('late').map((v) => v.toFixed(2)).join(' to ')} °C`;
	});

	// ---- carbon ----
	const carbon = pages[CARBON];
	const budgets = JSON.parse(readFileSync(join(appDir, '..', 'packs', 'ar6-budgets', 'budgets.json'), 'utf8'));
	const PATHS = ['ssp119', 'ssp126', 'ssp245', 'ssp370', 'ssp585'];
	const carbonReady = (same) => carbon.locator(`[data-testid=status][data-state=ready][data-same=${same}]`).waitFor({ state: 'attached', timeout: 120_000 });

	await check('experiments-budgets', 'every assessed budget equals the pack, and the page says what the columns mean', async () => {
		await carbonReady(false);
		let compared = 0;
		for (const a of budgets.assessments) {
			for (const [limit, values] of Object.entries(a.budgets)) {
				const row = carbon.getByTestId('budgets').locator(`[data-assessment=${a.id}][data-limit="${limit}"]`);
				expect((await row.locator('td.num').allTextContents()).map(number).join() === values.join(), `${a.id}, ${limit} °C`);
				expect((await row.textContent()).includes(String(a.from)) && (await row.textContent()).includes(a.label), `${a.id}: start or name`);
				compared += values.length;
			}
		}
		for (const [limit, value] of Object.entries(budgets.global_carbon_budget_2026.average)) {
			const cells = await carbon.getByTestId('budgets').locator(`[data-assessment=gcb2026][data-limit="${limit}"] td.num`).allTextContents();
			expect(cells.join() === ['–', '–', String(value), '–', '–'].join(), `Global Carbon Budget, ${limit}: ${cells}`);
			compared += 1;
		}
		const heads = (await carbon.getByTestId('budgets').locator('thead th.num').allTextContents()).map((t) => parseInt(t, 10));
		expect(heads.join() === budgets.likelihoods.join(), `columns ${heads}`);
		expect((await carbon.locator('main').innerText()).includes('chances of staying below the limit, not error bars'), 'the page does not say what the ranges are');
		for (const limit of ['2.0', '1.7', '1.5']) {
			await carbon.getByTestId('limit').selectOption(limit);
			equal(await shown(carbon, 'even'), budgets.assessments[0].budgets[limit][budgets.likelihoods.indexOf(50)], 0, `even chance, ${limit}`);
		}
		return `${compared} budgets`;
	});
	await check('experiments-uncertainties', 'the uncertainties of a budget equal the pack, largest first', async () => {
		const text = await carbon.getByTestId('uncertainties').textContent();
		const u = budgets.ar6_uncertainties;
		const order = [['how much it has warmed', u.historical_warming], ['warming after net zero', u.zero_emissions_commitment], ['how strongly the other', u.non_co2_forcing_and_response], ['how far those are cut', u.non_co2_mitigation], ['recent emissions', u.recent_emissions]];
		expect(order.length === Object.keys(u).length, 'the pack has an uncertainty that is not checked here');
		const got = [...text.matchAll(/±([\d,]+)/g)].map((m) => number(m[1]));
		expect(got.join() === order.map(([, v]) => v).join(), `page ${got}`);
		expect(got.every((v, i) => i === 0 || v <= got[i - 1]), `not largest first: ${got}`);
		order.forEach(([words, value]) => expect(text.replaceAll(/\s+/g, ' ').split(words)[1]?.match(/±([\d,]+)/)?.[1] === String(value), `${words}: not ${value}`));
		return got.join(', ');
	});

	async function compareLines(same) {
		const ownCo2 = (id) => (table, at) => {
			const own = co2[id];
			for (const y of range(2022, 2299)) for (const s of ['CO2 FFI', 'CO2 AFOLU']) table[at(s, y)] = own(s, y);
		};
		const lines = [];
		for (const id of PATHS) {
			const run = same ? fair('ssp245', ownCo2(id)) : fair(id);
			const emitted = [0];
			for (const y of range(1850, 2099)) emitted.push(emitted.at(-1) + run.co2(y));
			const since = (y) => emitted[y - 1850] - emitted[170];
			const median = new Map(range(2020, 2100).map((y) => [y, run.median(y)]));
			const until = range(2020, 2100).reduce((a, y) => (since(y) > since(a) ? y : a));
			const slope = (median.get(until) - median.get(2020)) / since(until);
			const bend = range(2020, until).map((y) => median.get(y) - median.get(2020) - slope * since(y)).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));
			const over = range(2021, 2100).find((y) => median.get(y) >= 1.5);
			const part = over && (1.5 - median.get(over - 1)) / (median.get(over) - median.get(over - 1));
			const want = [until, since(until).toFixed(0), (slope * 1000).toFixed(2), bend.toFixed(2)].map(Number);
			const cells = await carbon.getByTestId('lines').locator(`[data-path=${id}] td`).allTextContents();
			expect(cells.slice(0, 4).map(number).join() === want.join(), `${id}: page ${cells}, direct ${want}`);
			const reached = over ? `${(since(over - 1) + part * (since(over) - since(over - 1))).toFixed(0)} (in ${over - 1})` : 'not by 2100';
			expect(cells[4].trim() === reached, `${id}: page "${cells[4]}", direct "${reached}"`);
			const drawn = await carbon.evaluate((i) => { const p = globalThis.__wdm.carbon.shown().paths[i]; return [Array.from(p.emitted), Array.from(p.warming)]; }, PATHS.indexOf(id));
			for (const y of [1950, 2020, 2060, 2100]) {
				near(drawn[0][y - 1850], emitted[y - 1850], 1e-6, `${id}, CO2 to ${y}`);
				near(drawn[1][y - 1850], run.median(y), 1e-9, `${id}, warming in ${y}`);
			}
			lines.push(`${id} ${want[2]} (${want[3]})`);
		}
		return lines.join(', ');
	}
	const co2 = {};
	await check('experiments-lines', 'slope, bend and the CO2 at 1.5 °C of each pathway equal direct runs', async () => {
		for (const id of PATHS) co2[id] = fair(id).emission;
		return compareLines(false);
	});
	await check('experiments-lines-same', 'the same with every pathway’s CO2 on the other emissions of SSP2-4.5', async () => {
		await carbon.getByTestId('same-others').check();
		await carbonReady(true);
		return compareLines(true);
	});
	await check('experiments-bars', 'the budget bars lie at the CO2 emitted before them plus the budget', async () => {
		const bars = await carbon.evaluate(() => globalThis.__wdm.carbon.bars().map((b) => b.bars));
		const at2020 = range(1850, 2019).reduce((t, y) => t + co2.ssp245('CO2 FFI', y) + co2.ssp245('CO2 AFOLU', y), 0);
		const recorded = readFileSync(join(appDir, '..', 'packs', 'emissions-history', 'global.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
		const since = recorded.filter(([y]) => y >= 2020 && y <= 2025).reduce((t, [, fossil, land]) => t + fossil + land, 0);
		budgets.assessments.forEach((a, k) =>
			Object.entries(a.budgets).forEach(([limit, values], i) => {
				const before = at2020 + (k === 0 ? 0 : since);
				expect(bars[k][i].limit === limit, `${bars[k][i].limit}`);
				near(bars[k][i].safe, before + values[4], 1e-6, `${a.id} ${limit}, 83%`);
				near(bars[k][i].even, before + values[2], 1e-6, `${a.id} ${limit}, 50%`);
				near(bars[k][i].risky, before + values[0], 1e-6, `${a.id} ${limit}, 17%`);
			})
		);
		// Each bar starts a whole budget after the emissions it is counted from, and the text under the chart says so.
		equal(await shown(carbon, 'before-ar6'), at2020, 0, 'emitted before AR6’s budgets');
		equal(await shown(carbon, 'before-igcc2025'), at2020 + since, 0, 'emitted before the update’s budgets');
		const hint = (await carbon.locator('p.hint').filter({ has: carbon.getByTestId('before-ar6') }).innerText()).replaceAll(/\s+/g, ' ');
		expect(hint.includes('from the budget for an 83% chance of staying below its limit to the one for a 17% chance'), hint);
		return `${at2020.toFixed(0)} GtCO2 before 2020, ${since.toFixed(0)} from 2020 to 2025`;
	});

	for (const [pack, file] of [['ar6-budgets', 'budgets.json'], ['emissions-history', 'global.csv']]) {
		await check(`experiments-tampered-${pack}`, 'a pack file that does not match its checksum is still reported after the runs have finished', async () => {
			const context = await newContext();
			await context.route(`**/model-packs/${pack}/${file}`, async (route) => {
				const response = await route.fetch();
				await route.fulfill({ response, body: `${await response.text()}\n` });
			});
			const bad = await open(`experiments/${CARBON}`, { context });
			await bad.locator('main').getByRole('alert').first().waitFor({ timeout: 30_000 });
			await bad.waitForFunction(() => globalThis.__wdm?.carbon?.shown(), null, { timeout: 120_000 });
			const alerts = await bad.locator('main').getByRole('alert').allTextContents();
			expect(alerts.length === 1 && alerts[0].includes(file) && alerts[0].includes('does not match the checksum'), `alerts: ${alerts.join('|') || 'none'}`);
			expect((await bad.getByTestId('status').getAttribute('data-state')) === 'failed', 'the page says it is ready');
			expect((await bad.locator('figure, [data-testid=lines], [data-testid=budgets]').count()) === 0, 'numbers are shown anyway');
			await context.close();
			return alerts[0];
		});
	}

	// ---- aerosols ----
	const aerosols = pages[AEROSOLS];
	const settled = (want) =>
		aerosols.waitForFunction(
			(w) => {
				const s = globalThis.__wdm.aerosols?.shown();
				return s && s.scenario === w.scenario && s.fast.factor === w.factor && s.fast.by === w.fast && s.slow.by === w.slow && document.querySelector('[data-testid=status]').dataset.state === 'ready';
			},
			want,
			{ timeout: 120_000 }
		);

	async function compareCuts({ scenario, factor, fast, slow }) {
		await settled({ scenario, factor, fast, slow });
		const base = fair(scenario);
		const cut = (by) => fair(scenario, (table, at) => { for (const y of range(2027, 2299)) table[at('Sulfur', y)] *= 1 + (factor - 1) * Math.min(1, (y - 2026) / (by - 2026)); });
		const without = fair(scenario, (table, at) => { for (const y of range(2027, 2299)) for (const s of ['CO2 FFI', 'CO2 AFOLU']) table[at(s, y)] = 0; });
		const extra = (a, b) => (y, p) => percentile(a.warming.map((w, m) => w[y - 1750] - b.warming[m][y - 1750]), p);
		const columns = [extra(cut(fast), base), extra(cut(slow), base), extra(base, without)];
		for (const y of [2030, 2035, 2040, 2050, 2075, 2100]) {
			const cells = await aerosols.getByTestId('table').locator(`[data-year="${y}"] td`).allTextContents();
			columns.forEach((column, i) => {
				const got = cells[i].replaceAll('−', '-').match(/-?\d+\.\d+/g).map(Number);
				[50, 5, 95].forEach((p, k) => equal(got[k], column(y, p), 2, `${scenario}, ${y}, column ${i}, p${p}`));
			});
		}
		const top = range(2027, 2100).reduce((a, y) => (columns[0](y, 50) > columns[0](a, 50) ? y : a));
		equal(await shown(aerosols, 'fast-peak'), columns[0](top, 50), 2, 'most warming by the fast cut');
		equal(await shown(aerosols, 'fast-peak-year'), top, 0, 'its year');
		const later = range(2027, 2100).filter((y) => columns[2](y, 50) <= columns[0](y, 50)).at(-1) + 1;
		equal(await shown(aerosols, 'overtakes'), later, 0, 'when CO2 overtakes');
		return `${scenario}: ${columns[0](top, 50).toFixed(2)} °C in ${top}, CO2 ahead from ${later}, ${columns[2](2100, 50).toFixed(2)} °C by 2100`;
	}
	await check('experiments-aerosols', 'the warming added by each schedule and by the CO2 to come equals direct runs, member by member', () =>
		compareCuts({ scenario: 'ssp245', factor: 0.2, fast: 2030, slow: 2060 }));
	await check('experiments-aerosols-edited', 'the same for another scenario, factor and schedules', async () => {
		await aerosols.getByTestId('scenario').selectOption('ssp370');
		await slide(aerosols, 'left', 50);
		await slide(aerosols, 'fast-by', 2035);
		await slide(aerosols, 'slow-by', 2080);
		return compareCuts({ scenario: 'ssp370', factor: 0.5, fast: 2035, slow: 2080 });
	});
	await check('experiments-aerosols-zero', 'with all the sulphur left the difference is exactly zero in every year', async () => {
		await slide(aerosols, 'left', 100);
		await settled({ scenario: 'ssp370', factor: 1, fast: 2035, slow: 2080 });
		const [edits, values] = await aerosols.evaluate(() => {
			const { extra, runs } = globalThis.__wdm.aerosols.shown();
			return [runs.fast.inputs.edits.length, [extra.fast, extra.slow].flatMap((e) => [e.low, e.median, e.high].map((v) => Array.from(v)))];
		});
		expect(edits === 1, 'the run was not an edited one, so this would prove nothing');
		expect(values.length === 6 && values.every((v) => v.length === 551 && v.every((x) => x === 0)), 'a difference that is not zero');
		expect(/is unchanged: no extra warming in any year/.test(await aerosols.getByTestId('headline').textContent()), 'the headline');
		return '551 years, both schedules, median and range';
	});

	await check('experiments-aerosols-kinds', 'the sulphur chart tells the record to 2021 from the scenario after it', async () => {
		const past = (id) => range(1950, 2021).map((y) => fair(id).emission('Sulfur', y));
		const lastRecorded = Number(readFileSync(join(appDir, '..', 'packs', 'scenarios', 'emissions_historical.csv'), 'utf8').trim().split('\n').at(-1).split(',')[0]);
		expect(Math.floor(lastRecorded) === 2021 && past('ssp126').join() === past('ssp370').join(), 'the scenarios do not share a record that ends in 2021');
		const text = (await aerosols.getByTestId('kind').last().innerText()).replaceAll(/\s+/g, ' ');
		expect(/observed emissions to 2021/i.test(text) && /illustrative the scenario from 2022 on/i.test(text), text);
		return text;
	});

	// ---- records, in a fresh workspace for each experiment ----
	const read = (path) => readFileSync(join(appDir, '..', path));
	const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
	const sorted = (items) => [...items].sort().join();
	function checkModule(model, crate) {
		const version = /^version\s*=\s*"([^"]+)"/m.exec(read(`crates/${crate}/Cargo.toml`)) ?? /\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(read('Cargo.toml'));
		expect(model.crate === crate && model.version === version[1], `expected ${crate} ${version[1]}, got ${model.crate} ${model.version}`);
		expect(model.sha256 === sha(read(`app/src/lib/models/wasm/${crate}.wasm`)), `${crate} module checksum`);
	}
	function checkRecord(run, experiment) {
		const fit = experiment === SENSITIVITY;
		checkModule(run.model, fit ? 'wdm-ebm' : 'wdm-fair');
		expect(sorted(run.packs.map((p) => p.name)) === (fit ? 'observations,scenarios' : 'scenarios'), `unexpected packs for ${run.id}`);
		for (const pack of run.packs) {
			const manifest = read(`packs/${pack.name}/manifest.json`);
			expect(pack.sha256 === sha(manifest), `${pack.name} checksum`);
			if (fit) {
				const paths = pack.name === 'observations'
					? ['igcc', 'hadcrut5', 'era5', 'jma'].map((name) => `data/temperature-${name}.csv`)
					: JSON.parse(manifest).files.filter((f) => !f.scenario || f.scenario === 'ssp245').map((f) => f.path);
				expect(sorted(pack.files) === sorted(paths), `${pack.name} files: ${pack.files}`);
			}
		}
		if (fit) {
			const { forcing, sensitivities, factors } = run.inputs;
			checkModule(forcing.model, 'wdm-fair');
			expect(forcing.output === 'forcing' && forcing.aerosols === `speciesForcing:${AEROSOL_SPECIES.join('+')}` && forcing.percentile === 50, 'wrong forcing pair');
			expect(sensitivities.length === 19 && factors.length === 21, 'incomplete grid');
		}
	}
	async function panelIds(page, count) {
		await page.waitForFunction((n) => document.querySelectorAll('[data-stored=true] [data-testid=lineage] [data-testid=run-id]').length === n, count, { timeout: 120_000 });
		const panels = page.getByTestId('lineage');
		const ids = await panels.getByTestId('run-id').allTextContents();
		expect(new Set(ids).size === count, `expected ${count} distinct records, got ${ids}`);
		const links = await panels.locator('a[href*="runs#"]').evaluateAll((anchors) => anchors.map((a) => a.hash.slice(1)));
		expect(links.join() === ids.join(), `links ${links} instead of ${ids}`);
		return ids;
	}
	async function visitRuns(page, ids, experiment) {
		const panel = page.getByTestId('lineage').first();
		await panel.locator('summary').first().click();
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout: 90_000 });
		await panel.getByRole('link', { name: 'Open it in the list of runs' }).click();
		await page.locator(`[data-testid=opened][data-run="${ids[0]}"]`).waitFor();
		const rows = page.getByTestId('runs').locator('tbody tr');
		await rows.first().waitFor();
		const listed = await rows.evaluateAll((items) => items.map((row) => row.dataset.stored === 'true' ? row.dataset.run : 'waiting'));
		expect(sorted(listed) === sorted(ids), `expected ${ids}, found ${listed}`);
		const { available, runs } = await page.evaluate(() => globalThis.__wdm.runs.list());
		expect(available && sorted(runs.map((r) => r.id)) === sorted(ids), 'the registry disagrees with the list');
		for (const run of runs) checkRecord(run, experiment);
		return ids.map((id) => runs.find((r) => r.id === id));
	}
	for (const [experiment, count] of [[CARBON, 5], [AEROSOLS, 4], [SENSITIVITY, 1]]) {
		await check(`experiments-records-${experiment}`, 'the panels lead to the runs with the build’s module versions and checksums, and a second visit adds none', async () => {
			const context = await newContext();
			try {
				const page = await open(`experiments/${experiment}`, { context });
				const first = await panelIds(page, count);
				const best = experiment === SENSITIVITY && await page.evaluate(() => globalThis.__wdm.sensitivity.results().best.error);
				const initial = await visitRuns(page, first, experiment);
				if (experiment === CARBON) expect(initial.map((r) => r.scenario.id).join() === PATHS.join(), 'wrong carbon pathways');
				else expect(initial.every((r) => r.scenario.id === 'ssp245'), 'wrong scenario');
				if (experiment === SENSITIVITY) expect(initial[0].summary.find((s) => s.name === 'RMS error of the best pair').value === best, 'the best fit differs');

				await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Experiments' }).click();
				await page.getByTestId('experiments').getByRole('link', { name: experiments.find((e) => slug(e) === experiment).name }).click();
				const second = await panelIds(page, count);
				expect(first.join() === second.join(), `changed ids: ${first} to ${second}`);
				if (experiment === SENSITIVITY) {
					await slide(page, 'ecs', 5);
					await page.waitForFunction(() => globalThis.__wdm?.sensitivity?.chosen().ecs === 5);
					await visitRuns(page, first, experiment);
					return 'one record for both forcings and all 399 pairs';
				}
				if (experiment === CARBON) {
					const budget = page.getByTestId('lineage-budget');
					await budget.locator('summary').first().click();
					for (const name of ['ar6-budgets', 'emissions-history', 'scenarios']) {
						const hash = await budget.locator(`[data-pack="${name}"]`).getByTestId('pack-hash').textContent();
						expect(hash === sha(read(`packs/${name}/manifest.json`)), `wrong ${name} checksum`);
					}
					await page.getByTestId('same-others').check();
					await page.locator('[data-testid=status][data-state=ready][data-same=true]').waitFor({ state: 'attached', timeout: 120_000 });
					const switched = await panelIds(page, count);
					const records = await visitRuns(page, [...switched, ...first], experiment);
					for (const [index, id] of PATHS.entries()) {
						const { scenario, inputs } = records[index];
						expect(scenario.id === 'ssp245' && inputs.edits.length === 2, `${id} base and edits`);
						for (const species of ['CO2 FFI', 'CO2 AFOLU']) {
							const edit = inputs.edits.find((e) => e.species === species);
							expect(edit.from === 2022 && edit.values.length === 278 && edit.values.every((v, i) => v === co2[id](species, 2022 + i)), `${id} ${species} edit`);
						}
					}
					return 'five pathways, then five runs with the other emissions of SSP2-4.5';
				}
				// Interrupt a completed result while it waits to be recorded, then drag
				// through the remaining values. Only the two settled sulphur cuts change.
				await slide(page, 'left', 100);
				await page.waitForFunction(() => globalThis.__wdm?.aerosols?.shown().fast.factor === 1 && document.querySelectorAll('[data-testid=not-recorded]').length === 4, null, { timeout: 120_000 });
				await page.getByTestId('left').evaluate(async (el) => {
					for (let left = 95; left >= 5; left -= 5) {
						el.value = String(left);
						el.dispatchEvent(new Event('input', { bubbles: true }));
						await new Promise((resolve) => requestAnimationFrame(resolve));
					}
				});
				await page.waitForFunction(() => globalThis.__wdm?.aerosols?.shown().fast.factor === 0.05, null, { timeout: 120_000 });
				const end = await panelIds(page, count);
				expect(end[0] === first[0] && end[1] === first[1], 'the baseline or the no-CO₂ run changed');
				const edited = await page.evaluate(() => {
					const { fast, slow } = globalThis.__wdm.aerosols.shown().runs;
					return [fast, slow].map((r) => r.inputs.edits[0].values);
				});
				const records = await visitRuns(page, [...end, ...first.slice(2)], experiment);
				expect(records[0].inputs.edits.length === 0 && records[1].inputs.edits.length === 2, 'wrong baseline pair');
				for (const [i, values] of edited.entries()) {
					const [edit] = records[i + 2].inputs.edits;
					expect(edit.species === 'Sulfur' && edit.from === 2027 && edit.values.join() === values.join(), 'wrong sulphur schedule');
				}
				// Let the unchanged schedules settle this time. They send identical edits.
				await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Experiments' }).click();
				await page.getByTestId('experiments').getByRole('link', { name: experiments.find((e) => slug(e) === experiment).name }).click();
				await panelIds(page, count);
				await slide(page, 'left', 100);
				await page.waitForFunction(() => globalThis.__wdm?.aerosols?.shown().fast.factor === 1 &&
					document.querySelectorAll('[data-stored=true] [data-testid=lineage] [data-testid=run-id]').length === 4, null, { timeout: 120_000 });
				const same = await page.getByTestId('lineage').getByTestId('run-id').allTextContents();
				expect(same[0] === first[0] && same[1] === first[1] && same[2] === same[3], 'identical sulphur edits should share one record');
				const [unchanged] = await visitRuns(page, [same[0], same[1], same[2], ...end.slice(2), ...first.slice(2)], experiment);
				expect(unchanged.inputs.edits.length === 0, 'baseline has edits');
				return 'four records on both visits, two more after twenty slider values and one for identical edits';
			} finally {
				await context.close();
			}
		});
	}


	// ---- changing trend ----
	const TRENDS = 'is-warming-accelerating';
	await check('experiments-trends', 'both fits use all complete years in each record, with a movable break and intervals for the change', async () => {
		const page = pages[TRENDS];
		await page.getByTestId('rates').waitFor();
		const table = page.locator('figure').getByText('Data table', { exact: true });
		await table.click();
		await page.locator('figure tbody tr').first().waitFor();
		const results = [];
		for (const id of ['temperature-igcc', 'temperature-hadcrut5']) {
			await page.getByTestId('dataset').selectOption(id);
			const annual = [...series(appDir, id)].filter(([year]) => year >= 1970);
			for (const year of [2000, 2015, 1980]) {
				await slide(page, 'break', year);
				const fit = await page.evaluate(() => globalThis.__wdm.trends.shown());
				const rows = await page.locator('figure tbody tr').evaluateAll((rs) => rs.map((r) => Array.from(r.cells, (c) => c.textContent)));
				expect(rows.length === annual.length, `${id} chart length`);
				// Check the normal equations on the live data, including any complete years
				// added since the separate fixed statsmodels comparison in trend.test.ts.
				for (const [line, split] of [[fit.single, false], [fit.split, true]]) {
					const sums = [0, 0, 0];
					annual.forEach(([y, value], i) => {
						const t = (y - 1970) / 10;
						const h = split ? Math.max(y - year, 0) / 10 : 0;
						const v = line.intercept.value + line.slope.value * t + fit.change.value * h;
						expect(line.fitted[i] === v, `${id} fitted line at ${y}`);
						const residual = value - v;
						sums[0] += residual;
						sums[1] += residual * t;
						sums[2] += residual * h;
						expect(Number(rows[i][0]) === y, `${id} year ${y}`);
						equal(number(rows[i][1]), value, 4, `${id} temperature ${y}`);
						equal(number(rows[i][split ? 3 : 2]), v, 4, `${id} fit ${y}`);
					});
					// Rounding in at most a few hundred annual terms.
					sums.forEach((s) => near(s, 0, 1e-10, `${id} ${year} residual moment`));
				}
				const cells = (await page.getByTestId('rates').locator('td').allTextContents()).map(number);
				const estimates = [fit.single.slope, fit.before, fit.after, fit.change];
				estimates.flatMap((e) => [e.value, e.se, e.low, e.high]).forEach((v, i) => equal(cells[i], v, 4, `${id} rate cell ${i}`));
				const includes = fit.change.low <= 0 && fit.change.high >= 0;
				expect((await page.getByTestId('verdict').innerText()).includes(includes ? 'includes zero' : 'excludes zero'), `${id} ${year} interval`);
				results.push(`${id} ${year} ${fit.change.value.toFixed(4)}`);
			}
		}
		await table.click();
		return results.join(', ');
	});


	// ---- net zero and scenario plausibility ----
	const NET_ZERO = 'what-happens-after-net-zero';
	const PLAUSIBILITY = 'how-plausible-are-high-scenarios';
	const scenarioYears = range(2022, 2100);
	const triplet = (values) => [5, 50, 95].map((p) => percentile(values, p));
	const directPaths = new Map();
	// Run each unedited scenario once for both checks. Sum year starts in order,
	// half weight at each end, to compare even the unrounded numbers exactly.
	function directPath(id) {
		if (directPaths.has(id)) return directPaths.get(id);
		const { out, co2 } = fair(id);
		expect(out.members === 841, `${id} has ${out.members} members`);
		const period = (at, first, end) => {
			let sum = at(first) / 2;
			for (let y = first + 1; y < end; y += 1) sum += at(y);
			return (sum + at(end) / 2) / (end - first);
		};
		const annual = [];
		const late = range(0, out.members - 1).map((m) => {
			const raw = (year) => out.temperature[(m * out.timebounds + year - 1750) * out.layers];
			const base = period(raw, 1850, 1901);
			const anomaly = (year) => raw(year) - base;
			if (id === 'ssp119' || id === 'ssp534-over') annual.push(scenarioYears.map((y) => (anomaly(y) + anomaly(y + 1)) / 2));
			return period(anomaly, 2081, 2101);
		});
		const path = { annual, warming: triplet(late), emissions: scenarioYears.map(co2) };
		directPaths.set(id, path);
		return path;
	}

	await check('experiments-net-zero', 'annual means, peaks, years above two levels and change from sustained net zero against 841 members', async () => {
		const page = pages[NET_ZERO];
		const table = page.getByTestId('net-zero');
		await table.waitFor({ timeout: 120_000 });
		const result = [];
		for (const level of ['1.5', '2.0']) {
			if (level === '2.0') await page.getByTestId('limit').selectOption(level);
			await table.getByText(`Years above ${level} °C`, { exact: true }).waitFor();
			const shown = await page.evaluate(() => globalThis.__wdm.netZero.shown().map(({ id, count, peak, duration, change, warming, low, high }) =>
				({ id, count, peak, duration, change, bands: [low, warming, high].map((b) => Array.from(b)) })));
			for (const id of ['ssp119', 'ssp534-over']) {
				const { annual, emissions } = directPath(id);
				const zero = emissions.findIndex((_, i) => emissions.slice(i).every((v) => v <= 0));
				const path = shown.find((p) => p.id === id);
				const cells = await table.locator(`[data-path="${id}"] td`).allTextContents();
				expect(path.count === 841 && zero >= 0 && number(cells[0]) === scenarioYears[zero], `${id} members or net-zero year`);
				if (level === '1.5') scenarioYears.forEach((year, i) => {
					const bands = triplet(annual.map((row) => row[i]));
					expect(bands.every((v, b) => path.bands[b][i] === v), `${id} annual mean in ${year}`);
				});
				const metrics = {
					peak: triplet(annual.map((row) => Math.max(...row))),
					duration: triplet(annual.map((row) => row.filter((v) => v > Number(level)).length)),
					change: triplet(annual.map((row) => row.at(-1) - row[zero]))
				};
				Object.entries(metrics).forEach(([key, values], i) => {
					const what = `${id} ${level} °C ${key}`;
					expect(values.every((v, j) => path[key][j] === v), `${what} before rounding`);
					const cell = cells[i + 1].replaceAll('−', '-').match(/-?\d+(?:\.\d+)?/g).map(Number);
					[1, 0, 2].forEach((j, k) => equal(cell[k], values[j], key === 'duration' ? 0 : 2, what));
				});
				result.push(`${id} peaks at ${metrics.peak[1].toFixed(2)} °C, ${metrics.duration[1]} years above ${level} °C`);
			}
		}
		return result.join('; ');
	});

	await check('experiments-plausibility', 'recorded and scenario CO₂ against the packs, 2081–2100 warming against FaIR and the stress test against the CMIP7 link', async () => {
		const page = pages[PLAUSIBILITY];
		const table = page.getByTestId('warming');
		await table.waitFor({ timeout: 120_000 });
		const pack = (path) => readFileSync(join(appDir, '..', 'packs', path), 'utf8');
		const csv = (path) => pack(path).trim().split(/\r?\n/).slice(1).map((line) => line.split(','));
		const manifest = JSON.parse(pack('scenarios/manifest.json'));
		const ids = manifest.model.scenarios;
		const labels = ids.map((id) => manifest.files.find((f) => f.path === `emissions_${id}.csv`).title.split(' emissions')[0]);
		const record = new Map(csv('emissions-history/global.csv').filter(([year, , , status]) => year >= 2022 && status === 'estimate')
			.map(([year, fossil, land]) => [Number(year), Number(fossil) + Number(land)]));
		const last = Math.max(...record.keys());
		const paths = await page.evaluate(() => globalThis.__wdm.plausibility.shown().paths.map(({ id, low, median, high, y }) => ({ id, warming: [low, median, high], y })));
		expect(ids.length === 8 && paths.map((p) => p.id).join() === ids.join(), 'the eight scenario paths');
		for (const { id, warming, y } of paths) {
			const direct = directPath(id);
			const input = csv(`scenarios/emissions_${id}.csv`);
			scenarioYears.forEach((year, i) => {
				const [midyear, fossil, land] = input[i];
				expect(Number(midyear) === year + 0.5 && y[i] === Number(fossil) + Number(land) && y[i] === direct.emissions[i], `${id} ${year} CO₂`);
			});
			expect(warming.every((v, i) => v === direct.warming[i]), `${id} warming before rounding`);
			const cells = await table.locator(`[data-path="${id}"] td`).allTextContents();
			[direct.emissions[last - 2022], direct.emissions.at(-1), ...direct.warming].forEach((v, i) => equal(number(cells[i]), v, i < 2 ? 3 : 2, `${id} column ${i}`));
		}
		const figure = page.locator('figure');
		const toggle = figure.getByText('Data table', { exact: true });
		await toggle.click();
		await figure.locator('tbody tr').first().waitFor();
		expect((await figure.locator('thead th').allTextContents()).slice(1).join() === ['Recorded CO₂', ...labels].join(), 'CO₂ chart labels');
		expect(await figure.locator('tbody tr').count() === record.size, 'initial comparison should cover only the overlap');
		await page.getByTestId('whole').check();
		await figure.getByRole('rowheader', { name: '2100', exact: true }).waitFor();
		const rows = await figure.locator('tbody tr').evaluateAll((rs) => rs.map((r) => Array.from(r.cells, (c) => c.textContent)));
		await toggle.click();
		expect(rows.length === scenarioYears.length, 'expected annual emissions from 2022 through 2100');
		scenarioYears.forEach((year, i) => {
			const [label, recorded, ...cells] = rows[i];
			expect(Number(label) === year && cells.length === 8, `CO₂ row ${year}`);
			if (record.has(year)) equal(number(recorded), record.get(year), 3, `recorded ${year}`);
			else expect(recorded === '–', `a projection shown as recorded in ${year}`);
			ids.forEach((id, j) => equal(number(cells[j]), directPath(id).emissions[i], 3, `${id} ${year}`));
		});
		expect(/SSP5-8\.5 as a stress test/.test(await page.locator('main').innerText()), 'SSP5-8.5 framing');
		const claim = new URL(await page.getByRole('link', { name: 'CMIP7 scenario design claim' }).evaluate((a) => a.href));
		expect(claim.pathname.endsWith('/knowledge') && claim.searchParams.get('id') === 'cmip7-high-emissions-implausible', claim.href);
		return `${record.size} recorded totals, ${ids.length} scenarios over ${rows.length} years and three warming percentiles per path`;
	});


	// ---- data ----
	const scenarioFiles = new Map(JSON.parse(readFileSync(join(appDir, '..', 'packs', 'scenarios', 'manifest.json'), 'utf8')).files.map((f) => [f.path, f.title]));
	for (const e of experiments) {
		await check(`experiments-sources-${slug(e)}`, 'the scenario files or trend records fetched are listed under Data, with their licences', async () => {
			// A profile of its own, so that nothing comes from a cache.
			const context = await newContext();
			const read = new Set();
			const observations = new Set();
			context.on('request', (request) => {
				const file = /\/model-packs\/scenarios\/([^?]+)/.exec(request.url())?.[1];
				if (file && file !== 'manifest.json') read.add(file);
				const data = /\/model-packs\/observations\/(data\/[^?]+)/.exec(request.url())?.[1];
				if (data) observations.add(data);
			});
			const page = await open(`experiments/${slug(e)}`, { context });
			await page.locator('figure').first().waitFor({ timeout: 120_000 });
			const rows = page.getByTestId('pack-sources').getByRole('listitem');
			await rows.first().waitFor();
			const listed = await rows.allTextContents();
			if (slug(e) === TRENDS) {
				expect(read.size === 0, 'trends should load no scenario files');
				const { files } = JSON.parse(readFileSync(join(appDir, '..', 'packs', 'observations', 'manifest.json'), 'utf8'));
				const inputs = files.filter((f) => ['temperature-igcc', 'temperature-hadcrut5'].includes(f.id));
				expect(inputs.length === 2 && observations.size === 2, 'expected two records');
				for (const { path, title, citation } of inputs) {
					expect(observations.has(path) && listed.some((row) => row.includes(title) && row.includes(citation) && row.includes('Licence of')), path);
				}
				await context.close();
				return [...observations].sort().join(', ');
			}
			expect(read.has('species_configs_properties.csv') && read.size >= 5, `the page's requests were not seen: ${[...read]}`);
			for (const file of read) expect(listed.some((row) => row.includes(scenarioFiles.get(file))), `${file} is read and not listed`);
			expect(listed.some((row) => /species definitions/.test(row) && /Apache-2\.0/.test(row) && /CC BY-SA 4\.0/.test(row)), 'the licence of the species table');
			await context.close();
			return [...read].sort().join(', ');
		});
	}

	// Last, because it moves every control.
	for (const e of experiments) {
		await check(`experiments-accessible-${slug(e)}`, 'every control has a label and answers to the keyboard; every chart has a description and a data table', async () => {
			const page = pages[slug(e)];
			const drawn = await charts(page);
			expect(drawn > 0, 'no charts');
			expect((await page.getByTestId('kind').count()) >= drawn, `${drawn} charts, and ${await page.getByTestId('kind').count()} labels of where values come from`);
			const sources = page.getByTestId('pack-sources').getByRole('listitem');
			await sources.first().waitFor();
			expect((await sources.allTextContents()).every((t) => /Licence of/.test(t)), 'data without a licence');
			return `${drawn} charts; ${(await keyboard(page)).join(', ')}`;
		});
	}
};
