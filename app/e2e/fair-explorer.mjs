// The FaIR explorer. Every number is checked against the WebAssembly module
// run directly under Node, with pathways, statistics and crossing years worked
// out again here, apart from the app's code. The module itself is tied to
// Python FaIR by the golden check below and by the crate's tests.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

const STEPS = 551;

function percentile(values, p) {
	const sorted = Float64Array.from(values).sort();
	const h = ((sorted.length - 1) * p) / 100;
	const low = Math.floor(h);
	return sorted[low] + (h - low) * (sorted[Math.ceil(h)] - sorted[low]);
}

async function direct(appDir) {
	const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
	const wasm = readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm'));
	const ensemble = (await instantiate(wasm)).createEnsemble(pack('species_configs_properties.csv'), pack('calibrated_constrained_parameters.csv'));
	const load = (scenario) => ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack(`emissions_${scenario}.csv`)], forcing: pack('forcing_solar_volcanic.csv') });
	/** `edit(get, set)` changes yearly emissions by species name before the run. */
	const run = (scenario, { edit, ...options } = {}) => {
		const input = load(scenario);
		if (edit) {
			const table = input.emissions();
			const at = (species, year) => (year - 1750) * ensemble.species.length + ensemble.speciesIndex(species);
			edit((species, year) => table[at(species, year)], (species, year, value) => (table[at(species, year)] = value));
			input.refresh();
		}
		const out = ensemble.run(input, options);
		input.free();
		return out;
	};
	return { ensemble, run };
}

/** Warming of each member over calendar years, above its 1850–1900 mean. A year is the average of its two ends. */
function warming(out, from, to) {
	const mean = (m, a, b) => {
		let sum = 0;
		for (let year = a; year <= b; year += 1) sum += (out.temperature[(m * STEPS + year - 1750) * out.layers] + out.temperature[(m * STEPS + year - 1749) * out.layers]) / 2;
		return sum / (b - a + 1);
	};
	return Array.from({ length: out.members }, (_, m) => mean(m, from, to) - mean(m, 1850, 1900));
}

export default async ({ appDir, check, expect, newContext, open }) => {
	const { ensemble, run } = await direct(appDir);
	const page = await open('fair');
	const text = async (locator) => (await locator.textContent()).replaceAll('−', '-').trim();
	const show = (v) => v.toFixed(2).replace(/^-0\.00$/, '0.00');
	/** Wait until the numbers on the page are those of its controls. */
	const settled = (p = page) => p.locator('[data-testid=run-status][data-status=ready]').waitFor({ timeout: 60_000 });
	const choose = async (scenario) => {
		await page.getByTestId('scenario').selectOption(scenario);
		await page.locator(`[data-testid=headline][data-scenario="${scenario}"][data-edited=false]`).waitFor({ timeout: 60_000 });
		await settled();
	};
	/** Undo all edits, if there are any. */
	const undo = async () => {
		if (await page.getByTestId('reset').isEnabled()) await page.getByTestId('reset').click();
	};
	const tab = (id) => page.getByTestId(`tab-${id}`).click();
	const cell = (table, row, name) => text(page.getByTestId(table).locator(`tr${row} [data-cell="${name}"]`));
	/** A chart builds its table when the details open, a moment after the click. */
	const openFigure = async (figure) => {
		await figure.locator('summary').click();
		await figure.locator('tbody tr').first().waitFor();
	};
	const openTable = async (p = page) => {
		const details = p.locator('details', { has: p.getByTestId('decades') });
		if (!(await details.evaluate((d) => d.open))) await details.locator('summary').click();
	};

	await settled();

	await check('explorer-scenario-database', 'the mitigation pathways link goes to the AR6 database record', async () => {
		const link = page.getByRole('link', { name: 'AR6 Scenarios Database', exact: true });
		expect(await link.isVisible(), 'no link to the database');
		const href = await link.getAttribute('href');
		expect(href === 'https://doi.org/10.5281/zenodo.7197970', `unexpected record: ${href}`);
	});

	await check('explorer-headlines', 'the three periods equal a direct run of the module, for three scenarios', async () => {
		const seen = [];
		for (const scenario of ['ssp126', 'ssp585', 'ssp245']) {
			await choose(scenario);
			const out = run(scenario);
			for (const [from, to] of [[2021, 2040], [2041, 2060], [2081, 2100]]) {
				const members = warming(out, from, to);
				const q = (p) => show(percentile(members, p));
				const row = `[data-period="${from}"]`;
				const got = [await cell('periods', row, 'p50'), await cell('periods', row, 'p17-83'), await cell('periods', row, 'p5-95')].join('; ');
				const want = [q(50), `${q(17)} to ${q(83)}`, `${q(5)} to ${q(95)}`].join('; ');
				expect(got === want, `${scenario} ${from}: page ${got}, Node ${want}`);
				if (from === 2081) seen.push(`${scenario} ${got}`);
			}
		}
		return seen.join(' | ');
	});

	await check('explorer-golden', 'the members on screen equal the Python FaIR golden file within 1e-10', async () => {
		const dir = join(appDir, '..', 'validation', 'fair', 'golden', 'fair-2.3');
		const entry = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).arrays.find((a) => a.run === 'deterministic' && a.name === 'temperature');
		const file = readFileSync(join(dir, entry.file));
		const [, count, steps, layers] = entry.shape;
		// Warming is relative to each member's own 1850–1900 mean: take the same off the golden series.
		const got = await page.evaluate(
			({ members, steps }) => {
				const { run } = globalThis.__wdm.session.current.get();
				return { scenario: run.inputs.scenario, edits: run.inputs.edits.length, series: members.map((m) => Array.from(run.series.warming.members.subarray(m * steps, (m + 1) * steps))) };
			},
			{ members: entry.members, steps }
		);
		expect(got.scenario === 'ssp245' && got.edits === 0, JSON.stringify([got.scenario, got.edits]));
		let worst = 0;
		got.series.forEach((series, i) => {
			const first = (entry.scenarios.indexOf('ssp245') * count + i) * steps;
			const golden = (t) => file.readDoubleLE((entry.offset + (first + t) * layers) * 8);
			let zero = 0;
			for (let t = 100; t <= 150; t += 1) zero += (golden(t) + golden(t + 1)) / 2 / 51;
			series.forEach((value, t) => (worst = Math.max(worst, Math.abs(value - (golden(t) - zero)))));
		});
		expect(worst < 1e-10, `worst difference ${worst} °C`);
		return `${entry.members.length} members, ${steps} years, worst difference ${worst.toExponential(1)} °C`;
	});

	await check('explorer-crossings', 'the years in which 1.5, 2 and 3 °C are crossed equal a search by hand over 20-year means', async () => {
		const out = run('ssp245');
		const first = { p5: {}, p50: {}, p95: {} };
		for (let start = 1990; start <= 2081; start += 1) {
			const members = warming(out, start, start + 19);
			for (const p of [5, 50, 95]) {
				const value = percentile(members, p);
				for (const level of [1.5, 2, 3]) if (value > level) first[`p${p}`][level] ??= start + 10;
			}
		}
		const seen = [];
		for (const level of [1.5, 2, 3]) {
			const row = `[data-level="${level}"]`;
			for (const [name, p] of [['median', 'p50'], ['earliest', 'p95'], ['latest', 'p5']]) {
				const want = String(first[p][level] ?? 'not reached');
				const got = await cell('crossings', row, name);
				expect(got === want, `${level} °C ${name}: page ${got}, by hand ${want}`);
			}
			seen.push(`${level} °C: ${await cell('crossings', row, 'median')} (${await cell('crossings', row, 'earliest')} to ${await cell('crossings', row, 'latest')})`);
		}
		return seen.join(', ');
	});

	await check('explorer-ar6', 'the AR6 column equals the pack, and is absent where AR6 has no range', async () => {
		const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'ar6-warming', name), 'utf8').trim().split('\n').slice(1).map((l) => l.trim().split(','));
		const [, , best, low, high] = pack('ts_warming_ranges_1850-1900_base_panel_b.csv').find((r) => r[0] === 'ssp245' && r[1] === 'total').map(Number);
		const long = await cell('periods', '[data-period="2081"]', 'ar6');
		expect(long === `${show(best)} (${show(low)} to ${show(high)})`, long);
		const near = pack('tas_global_SSP2_4_5.csv').map((r) => r.map(Number)).filter((r) => r[0] >= 2021 && r[0] <= 2040);
		const mean = (c) => show(near.reduce((s, r) => s + r[c], 0) / 20);
		const got = await cell('periods', '[data-period="2021"]', 'ar6');
		expect(near.length === 20 && got === `${mean(2)} (${mean(1)} to ${mean(3)})`, got);
		// Only the long-term row is AR6's assessment of its period, and the page says so in place.
		const basis = await page.locator('[data-cell=ar6-basis]').allTextContents();
		expect(basis.length === 3 && /^Not assessed/.test(basis[0]) && /^Not assessed/.test(basis[1]) && /^Assessed/.test(basis[2]), basis.join('; '));
		await choose('ssp460');
		expect((await page.locator('[data-cell=ar6]').count()) === 0, 'an AR6 range is shown for SSP4-6.0');
		await choose('ssp245');
		return `2081–2100: ${long}; 2021–2040: ${got}`;
	});

	await check('explorer-all', 'running all eight scenarios lists each with its median, and AR6 beside the five it assessed', async () => {
		await page.getByTestId('run-all').click();
		await page.getByTestId('all-status').filter({ hasText: '8 scenarios run' }).waitFor({ timeout: 120_000 });
		const figure = page.locator('figure').filter({ hasText: 'Warming in 2081–2100 by scenario' });
		await openFigure(figure);
		const rows = Object.fromEntries(await figure.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [tr.cells[0].textContent.trim(), tr.cells[1].textContent.trim()])));
		expect(Object.keys(rows).length === 13, Object.keys(rows).join());
		const want = show(percentile(warming(run('ssp370'), 2081, 2100), 50));
		expect(rows['SSP3-7.0, this model'] === want && rows['SSP3-7.0, AR6'] === '3.60', JSON.stringify(rows));
		return Object.entries(rows).map(([k, v]) => `${k} ${v}`).join('; ');
	});

	// ---- editing ----

	/** SSP2-4.5 with fossil CO2 of 10 in 2050 and land use of −3 in 2070, worked out here. */
	const byDecade = (get, set) => {
		const change = (species, decade, value) => {
			const d = value - get(species, decade);
			for (let y = decade - 9; y < decade + 10; y += 1) set(species, y, get(species, y) + d * (1 - Math.abs(y - decade) / 10));
		};
		change('CO2 FFI', 2050, 10);
		change('CO2 AFOLU', 2070, -3);
	};

	await check('explorer-edit', 'editing two decades in the table gives the numbers of an edit made by hand in Node, and warms less', async () => {
		await openTable();
		await page.getByTestId('fossil-2050').fill('10');
		await page.getByTestId('fossil-2050').press('Tab');
		await page.getByTestId('landUse-2070').fill('-3');
		await page.getByTestId('landUse-2070').press('Tab');
		await settled();
		const base = warming(run('ssp245'), 2081, 2100);
		const edited = warming(run('ssp245', { edit: byDecade }), 2081, 2100);
		const got = [await text(page.getByTestId('p50')), await text(page.getByTestId('p5')), await text(page.getByTestId('p95'))].join();
		const want = [50, 5, 95].map((p) => show(percentile(edited, p))).join();
		expect(got === want, `page ${got}, Node ${want}`);
		const difference = percentile(edited.map((v, m) => v - base[m]), 50);
		expect((await text(page.getByTestId('effect-p50'))) === show(difference), `${await text(page.getByTestId('effect-p50'))} against ${difference}`);
		expect(difference < -0.05, `cutting CO2 changed warming by ${difference}`);
		return `median ${show(percentile(base, 50))} to ${show(percentile(edited, 50))} °C; change within members ${show(difference)} °C`;
	});

	await check('explorer-size', 'the change is the size that AR6’s warming per tonne of CO2 implies (0.27 to 0.63 °C per 1000 Gt)', async () => {
		let removed = 0;
		run('ssp245', {
			members: [0, 1],
			edit: (get, set) => {
				const total = () => Array.from({ length: 74 }, (_, i) => get('CO2 FFI', 2027 + i) + get('CO2 AFOLU', 2027 + i)).reduce((a, b) => a + b, 0);
				const before = total();
				byDecade(get, set);
				removed = before - total();
			}
		});
		const shown = Number((await text(page.getByTestId('cumulative'))).replace(',', ''));
		const change = -Number(await text(page.getByTestId('effect-p50')));
		const perThousand = (change / removed) * 1000;
		expect(perThousand > 0.27 && perThousand < 0.63, `${perThousand} °C per 1000 Gt`);
		return `${removed.toFixed(0)} Gt less (${shown} Gt emitted), ${change} °C: ${perThousand.toFixed(2)} °C per 1000 Gt`;
	});

	await check('explorer-sulfur', 'halving sulfur alone warms, halving methane alone cools, each as a run in Node says', async () => {
		const seen = [];
		const base = warming(run('ssp245'), 2081, 2100);
		for (const [key, species, sign] of [['sulfur', 'Sulfur', 1], ['ch4', 'CH4', -1]]) {
			await undo();
			await page.getByTestId(`scale-${key}`).fill('0.5');
			await settled();
			const edit = (get, set) => {
				for (let y = 2027; y <= 2299; y += 1) set(species, y, get(species, y) * (1 - 0.5 * Math.min(1, (y - 2026) / 24)));
			};
			const members = warming(run('ssp245', { edit }), 2081, 2100);
			const want = percentile(members.map((v, m) => v - base[m]), 50);
			const got = await text(page.getByTestId('effect-p50'));
			expect(got === show(want) && Math.sign(want) === sign, `${species}: page ${got}, Node ${want}`);
			seen.push(`${species} ×0.5: ${got} °C`);
		}
		return seen.join(', ');
	});

	/** Yearly emissions of a species in a scenario, as the module reads them. */
	const emitted = (scenario, species, year) => {
		let value;
		run(scenario, { members: [0, 1], edit: (get) => (value = get(species, year)) });
		return value;
	};

	await check('explorer-gas-paths', 'an edited gas is drawn and tabled against the scenario', async () => {
		await choose('ssp245');
		for (const [key, species] of [['ch4', 'CH4'], ['n2o', 'N2O'], ['sulfur', 'Sulfur']]) {
			expect((await page.getByTestId(`path-${key}`).count()) === 0, `${key} is drawn before it is edited`);
			await page.getByTestId(`scale-${key}`).fill('0.5');
			const figure = page.getByTestId(`path-${key}`).locator('figure');
			await openFigure(figure);
			for (const [year, factor] of [[2026, 1], [2038, 0.75], [2100, 0.5]]) {
				const cells = await figure.getByRole('row').filter({ has: page.getByRole('rowheader', { name: String(year), exact: true }) }).getByRole('cell').allTextContents();
				const own = emitted('ssp245', species, year);
				const want = [own * factor, own].map((v) => v.toFixed(1)).join();
				expect(cells.join() === want, `${species} in ${year}: page ${cells}, by hand ${want}`);
			}
		}
		await undo();
		await settled();
	});

	await check('explorer-refusals', 'a peak year without CO2 to bring down, and decade values far outside the scenarios, are refused with a message', async () => {
		await choose('ssp119');
		const before = await text(page.getByTestId('headline'));
		await page.getByTestId('shape').check();
		await page.getByTestId('net-zero').fill('2090');
		await page.getByTestId('net-zero').press('Tab');
		await page.getByTestId('peak').fill('2070');
		await page.getByTestId('peak').press('Tab');
		const why = await text(page.getByTestId('refused-shape'));
		expect(/already at or below zero in 2070/.test(why), why);
		expect((await page.getByTestId('peak').inputValue()) === '2030', 'the field shows a year that is not in use');
		await settled();
		const label = await text(page.getByTestId('headline'));
		expect(/falling from 2030 to net zero in 2090/.test(label) && label !== before, label);
		await page.getByTestId('shape').uncheck();
		await settled();
		expect((await text(page.getByTestId('headline'))) === before && (await page.locator('[data-cell=ar6]').count()) === 3, 'the scenario did not come back');

		await choose('ssp245');
		await openTable();
		const unedited = await page.getByTestId('fossil-2050').inputValue();
		await page.getByTestId('fossil-2050').fill('-1000');
		await page.getByTestId('fossil-2050').press('Tab');
		expect(/Fossil CO₂ in 2050 must be from -25 to 150/.test(await text(page.getByTestId('refused-decades'))), await text(page.getByTestId('refused-decades')));
		expect((await page.getByTestId('fossil-2050').inputValue()) === unedited, 'the refused value stays in the field');
		// By keyboard the value stops at the limit.
		const handle = page.getByRole('slider', { name: 'Fossil CO₂ in 2060' });
		await handle.focus();
		for (let i = 0; i < 10; i += 1) await page.keyboard.press('PageDown');
		expect((await handle.getAttribute('aria-valuenow')) === '-25' && (await handle.getAttribute('aria-valuemin')) === '-25', await handle.getAttribute('aria-valuenow'));
		expect((await page.getByTestId('refused-decades').count()) === 0, 'the message outlives the next edit');
		await undo();
		await settled();
		return why;
	});

	await check('explorer-variability', 'with natural variability an edit is compared with the same scenario under the same noise', async () => {
		await choose('ssp245');
		await page.getByTestId('scale-ch4').fill('0.5');
		await settled();
		// Switched on after the edit: the scenario has not been run with variability yet.
		await page.getByTestId('variability').check();
		await settled();
		const edit = (get, set) => {
			for (let y = 2027; y <= 2299; y += 1) set('CH4', y, get('CH4', y) * (1 - 0.5 * Math.min(1, (y - 2026) / 24)));
		};
		const noisy = warming(run('ssp245', { edit, stochastic: true }), 2081, 2100);
		const base = warming(run('ssp245', { stochastic: true }), 2081, 2100);
		const calm = warming(run('ssp245'), 2081, 2100);
		const got = [await text(page.getByTestId('p5')), await text(page.getByTestId('p95'))].join();
		expect(got === [5, 95].map((p) => show(percentile(noisy, p))).join(), got);
		const range = (from) => {
			const change = noisy.map((v, m) => v - from[m]);
			return `${show(percentile(change, 50))} °C (${show(percentile(change, 5))} to ${show(percentile(change, 95))})`;
		};
		const effect = page.getByTestId('effect').filter({ hasText: range(base).replaceAll('-', '−') });
		await effect.waitFor({ timeout: 60_000 }).catch(() => {});
		expect((await effect.count()) === 1, `page "${(await page.getByTestId('effect').allTextContents()).join()}", Node ${range(base)}`);
		expect(range(base) !== range(calm), 'this cannot tell the same noise from none');
		await page.getByTestId('variability').uncheck();
		await settled();
		await undo();
		await settled();
		return `${range(base)}; against a run without noise it would be ${range(calm)}`;
	});

	await check('explorer-horizon', 'until 2300 the crossings are searched to 2299, the plume goes there, and the extensions are explained', async () => {
		await choose('ssp245');
		const near = await page.locator('[data-testid=crossings] [data-cell=share]').allTextContents();
		await page.getByTestId('horizon').selectOption('2300');
		const out = run('ssp245');
		const first = {};
		const crossed = { 1.5: new Set(), 2: new Set(), 3: new Set() };
		for (let start = 1990; start <= 2280; start += 1) {
			const members = warming(out, start, start + 19);
			for (const level of [1.5, 2, 3]) {
				for (const p of [5, 50, 95]) if (percentile(members, p) > level) first[`${level} ${p}`] ??= start + 10;
				members.forEach((v, m) => v > level && crossed[level].add(m));
			}
		}
		const seen = [];
		for (const level of [1.5, 2, 3]) {
			const row = `[data-level="${level}"]`;
			const got = [];
			for (const name of ['median', 'earliest', 'latest', 'share']) got.push(await cell('crossings', row, name));
			const want = [...[50, 95, 5].map((p) => String(first[`${level} ${p}`] ?? 'not reached')), `${Math.round((crossed[level].size / 841) * 100)}%`];
			expect(got.join() === want.join(), `${level} °C: page ${got}, by hand ${want}`);
			seen.push(`${level} °C ${got.join(' ')}`);
		}
		const far = await page.locator('[data-testid=crossings] [data-cell=share]').allTextContents();
		expect(far.join() !== near.join(), 'the longer search changes nothing here, so it is not tested');
		expect(await page.getByText('After 2100 the scenarios follow simple extensions').isVisible(), 'no note on the extensions');
		const figure = page.locator('figure').filter({ hasText: 'Global surface warming' });
		await openFigure(figure);
		const last = Number(await figure.locator('tbody tr').last().getByRole('rowheader').textContent());
		expect(last >= 2299, `the plume's table ends in ${last}`);
		await page.getByTestId('horizon').selectOption('2100');
		expect((await page.getByText('After 2100 the scenarios follow simple extensions').count()) === 0, 'the note stays');
		return seen.join('; ');
	});

	await check('explorer-base-missing', 'if a scenario’s emissions cannot be read the editor shows none, and an edit after a retry uses the right ones', async () => {
		const context = await newContext();
		const other = await open('fair', { context });
		await settled(other);
		const file = '**/emissions_ssp585.csv*';
		await context.route(file, (route) => route.abort());
		await other.getByTestId('scenario').selectOption('ssp585');
		await other.getByTestId('base-error').waitFor({ timeout: 60_000 });
		expect((await other.getByTestId('fossil-2050').count()) === 0, 'another scenario’s emissions are on show');
		await context.unroute(file);
		await other.getByTestId('retry-base').click();
		await other.locator('[data-testid=headline][data-scenario=ssp585]').waitFor({ timeout: 60_000 });
		await settled(other);
		await openTable(other);
		const shown = Number(await other.getByTestId('fossil-2050').inputValue());
		const own = emitted('ssp585', 'CO2 FFI', 2050);
		expect(shown === Number(own.toFixed(2)), `the editor says ${shown}, the scenario ${own}`);
		await other.getByTestId('fossil-2050').fill('0');
		await other.getByTestId('fossil-2050').press('Tab');
		await settled(other);
		const used = await other.evaluate(() => globalThis.__wdm.session.current.get().run.inputs.edits[0].values[2050 - 2027]);
		expect(Math.abs(used) < 1e-9, `0 was typed, the run used ${used}`);
		await context.close();
		return `fossil CO2 in 2050: ${shown} Gt, then 0`;
	});

	await check('explorer-base-read-once', 'emissions that cannot be read are asked for once per choice, so an error on show is final until someone tries again', async () => {
		const context = await newContext();
		const other = await open('fair', { context });
		await settled(other);
		let asked = 0;
		await context.route('**/emissions_ssp585.csv*', (route) => {
			asked += 1;
			return route.abort();
		});
		const times = [];
		for (const attempt of [() => other.getByTestId('scenario').selectOption('ssp585'), () => other.getByTestId('retry-base').click()]) {
			asked = 0;
			await attempt();
			await other.getByTestId('base-error').waitFor({ timeout: 60_000 });
			// The run starts a moment after the choice and needs the emissions too.
			await other.waitForTimeout(500);
			times.push(asked);
		}
		expect(times.join() === '1,1', `read ${times.join(' and ')} times`);
		await context.close();
		return 'one read for the choice, one for the retry';
	});

	await check('explorer-net-zero', 'peak 2030 and net zero 2060 gives the run of that straight line, and the page names the year', async () => {
		await undo();
		await page.getByTestId('shape').check();
		await page.getByTestId('net-zero').fill('2060');
		await page.getByTestId('net-zero').press('Tab');
		await settled();
		expect((await text(page.getByTestId('net-zero-year'))) === '2060', await text(page.getByTestId('carbon-facts')));
		const edit = (get, set) => {
			const top = get('CO2 FFI', 2030) + get('CO2 AFOLU', 2030);
			for (let y = 2031; y <= 2299; y += 1) set('CO2 FFI', y, Math.max(0, (top * (2060 - y)) / 30) - get('CO2 AFOLU', y));
		};
		const want = show(percentile(warming(run('ssp245', { edit }), 2081, 2100), 50));
		expect((await text(page.getByTestId('p50'))) === want, `page ${await text(page.getByTestId('p50'))}, Node ${want}`);
		return `${want} °C`;
	});

	await check('explorer-drag', 'a decade moves by keyboard and by dragging, and the page keeps up', async () => {
		await undo();
		await settled();
		const handle = page.getByRole('slider', { name: 'Fossil CO₂ in 2060' });
		const value = async () => Number(await handle.getAttribute('aria-valuenow'));
		const before = await value();
		await handle.focus();
		await page.keyboard.press('ArrowDown');
		expect(Math.abs((await value()) - (before - 1)) < 0.01, `${before} to ${await value()}`);
		await page.keyboard.press('Delete');
		expect((await value()) === before, 'Delete does not restore the scenario');
		await settled();
		await page.locator('[data-testid=headline][data-edited=false]').waitFor();
		await handle.scrollIntoViewIfNeeded();
		const box = await handle.locator('.dot').boundingBox();
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
		await page.mouse.move(x, y);
		const first = await text(page.getByTestId('p50'));
		await page.mouse.down();
		try {
			let responding = false;
			for (let i = 1; i <= 60; i += 1) {
				await page.mouse.move(x, y + i);
				await page.waitForTimeout(25); // pace the input
				const status = await page.getByTestId('run-status').getAttribute('data-status');
				const shown = await text(page.getByTestId('p50'));
				if (i < 60 && (status === 'running' || shown !== first)) responding = true;
			}
			expect(responding, 'no run started while the pointer was moving');
			// #196 requires the median itself to change with the pointer
			// still down, even if the last move precedes the model's answer.
			await page.waitForFunction((old) => {
				const value = document.querySelector('[data-testid=p50]')?.textContent?.replaceAll('−', '-').trim();
				return value && Number.isFinite(Number(value)) && value !== old;
			}, first);
			const during = await text(page.getByTestId('p50'));
			expect(during !== first, `the median stayed at ${first} °C during the drag`);
		} finally {
			await page.mouse.up();
		}
		await settled();
		expect((await value()) < before - 5, `${before} to ${await value()}`);
		const inputs = await page.evaluate(() => globalThis.__wdm.session.current.get().run.inputs.edits[0].values[2060 - 2027]);
		expect(Math.abs(inputs - (await value())) < 0.01, `the run used ${inputs}, the control says ${await value()}`);
		return `${before} to ${await value()} Gt; median ${first} to ${await text(page.getByTestId('p50'))} °C`;
	});

	await check('explorer-latency', 'time from an edit to its numbers on screen', async () => {
		await undo();
		await settled();
		const times = await page.evaluate(async () => {
			const input = document.querySelector('[data-testid=scale-ch4]');
			const status = document.querySelector('[data-testid=run-status]');
			const until = (want) =>
				new Promise((resolve) => {
					const look = () => status.dataset.status === want && (observer.disconnect(), resolve());
					const observer = new MutationObserver(look);
					observer.observe(status, { attributes: true });
					look();
				});
			const times = [];
			for (let i = 0; i < 20; i += 1) {
				const start = performance.now();
				input.value = String(i % 2 ? 1.5 : 0.5);
				input.dispatchEvent(new Event('input', { bubbles: true }));
				await until('running');
				await until('ready');
				// Until the frame with the new numbers and chart has been drawn.
				await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
				times.push(performance.now() - start);
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			return times.sort((a, b) => a - b);
		});
		expect(times[10] < 5000, `median ${times[10]} ms`);
		return `median ${Math.round(times[10])} ms, ${Math.round(times[0])} to ${Math.round(times[19])}, 20 edits`;
	});

	// ---- the other views ----

	await check('explorer-concentrations', 'the concentration tables equal a direct run', async () => {
		await choose('ssp245');
		await tab('concentrations');
		await page.locator('[data-testid=concentrations][data-stale=false]').waitFor({ timeout: 60_000 });
		const figure = page.locator('figure').filter({ hasText: 'CO₂ concentration' });
		await openFigure(figure);
		const cells = await figure.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '2100', exact: true }) }).getByRole('cell').allTextContents();
		const out = run('ssp245', { concentration: true, species: ['CO2'] });
		const members = Array.from({ length: 841 }, (_, m) => out.concentration[m * STEPS + 350]);
		const q = (p) => percentile(members, p).toFixed(0);
		expect(cells.join() === [q(50), `${q(5)} to ${q(95)}`, `${q(17)} to ${q(83)}`].join(), cells.join());
		return `CO2 in 2100: ${cells[0]} ppm (${cells[1]})`;
	});

	await check('explorer-forcing', 'forcing by cause equals a direct run, and the parts add up to the total within 1e-9 W m⁻²', async () => {
		await tab('forcing');
		await page.locator('[data-testid=forcing][data-stale=false]').waitFor({ timeout: 60_000 });
		const residual = Number(await page.getByTestId('residual').getAttribute('data-value'));
		expect(residual < 1e-9, `the page's parts miss its total by ${residual}`);
		const figure = page.locator('figure').filter({ hasText: 'Forcing by cause at the start of' });
		await openFigure(figure);
		const rows = Object.fromEntries(
			await figure.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [tr.cells[0].textContent.trim(), [tr.cells[1].textContent, tr.cells[2].textContent].map((t) => t.replaceAll('−', '-').trim())]))
		);
		const out = run('ssp245', { speciesForcing: true, forcingSum: true, species: [...ensemble.species] });
		const width = ensemble.species.length;
		let worst = 0;
		for (let i = 0; i < 841 * STEPS; i += 1) {
			let sum = 0;
			for (let s = 0; s < width; s += 1) sum += out.speciesForcing[i * width + s] || 0;
			worst = Math.max(worst, Math.abs(sum - out.forcingSum[i]));
		}
		expect(worst < 1e-9, `species miss the total by ${worst} in Node`);
		const at2050 = (species) => Array.from({ length: 841 }, (_, m) => out.speciesForcing[(m * STEPS + 300) * width + ensemble.speciesIndex(species)]);
		const q = (values) => [show(percentile(values, 50)), `${show(percentile(values, 5))} to ${show(percentile(values, 95))}`].join('; ');
		for (const [label, species] of [['CO₂', 'CO2'], ['CH₄', 'CH4'], ['Aerosol–cloud', 'Aerosol-cloud interactions'], ['Ozone', 'Ozone']]) {
			expect(rows[label].join('; ') === q(at2050(species)), `${label}: page ${rows[label]}, Node ${q(at2050(species))}`);
		}
		const total = q(Array.from({ length: 841 }, (_, m) => out.forcingSum[m * STEPS + 300]));
		expect(rows.Total.join('; ') === total, `total: page ${rows.Total}, Node ${total}`);
		expect(Object.keys(rows).length === 13, Object.keys(rows).join());
		return `2050 total ${total} W m⁻²; page residual ${residual.toExponential(1)}, Node ${worst.toExponential(1)}`;
	});

	await check('explorer-sensitivity', 'filtering by ECS keeps the members it should and gives their warming, with the warning shown', async () => {
		await tab('sensitivity');
		await page.getByTestId('ecsMin').fill('3.5');
		const out = run('ssp245');
		const members = warming(out, 2081, 2100).filter((_, m) => out.ecs[m] >= 3.5);
		const status = page.getByTestId('filter-status');
		const got = await text(status);
		expect(got.startsWith(`${members.length} of 841 members: median ${show(percentile(members, 50))} °C in 2081–2100 (5–95%: ${show(percentile(members, 5))} to ${show(percentile(members, 95))})`), got);
		expect(await page.getByText('For exploration only.').isVisible(), 'no warning');
		await page.getByRole('img', { name: /Warming against aerosol forcing/ }).waitFor({ timeout: 60_000 });
		await page.getByTestId('ecsMin').fill('11');
		expect(/No member/.test(await text(status)), await text(status));
		return got.split('.  ')[0];
	});

	// ---- pinning ----

	await check('explorer-pins', 'pinned runs, one of them edited, survive a reload, with differences taken member by member', async () => {
		await choose('ssp245');
		await page.getByTestId('pin').click();
		await page.getByText('Pinned: SSP2-4.5.').waitFor({ timeout: 60_000 });
		await openTable();
		await page.getByTestId('fossil-2050').fill('10');
		await page.getByTestId('fossil-2050').press('Tab');
		await page.getByTestId('landUse-2070').fill('-3');
		await page.getByTestId('landUse-2070').press('Tab');
		await settled();
		await page.getByTestId('pin').click();
		await page.getByText('Pinned: SSP2-4.5, fossil CO₂ edited, land-use CO₂ edited.').waitFor({ timeout: 60_000 });
		await tab('compare');
		const stored = page.locator('[data-testid=pins] tr[data-stored=true]');
		await stored.nth(1).waitFor({ timeout: 60_000 });

		await page.reload();
		await settled();
		await tab('compare');
		const difference = page.locator('[data-testid=differences] tr[data-difference]');
		await difference.waitFor({ timeout: 60_000 });
		expect((await stored.count()) === 2, `${await stored.count()} pinned runs after the reload`);
		const base = warming(run('ssp245'), 2081, 2100);
		const edited = warming(run('ssp245', { edit: byDecade }), 2081, 2100);
		const q = (values, p) => show(percentile(values, p));
		const medians = (await page.locator('[data-testid=pins] [data-cell=p50]').allTextContents()).join();
		expect(medians === [q(base, 50), q(edited, 50)].join(), medians);
		const change = edited.map((v, m) => v - base[m]);
		const got = [await text(difference.locator('[data-cell=p50]')), await text(difference.locator('[data-cell="p5-95"]'))].join('; ');
		const want = `${q(change, 50)}; ${q(change, 5)} to ${q(change, 95)}`;
		expect(got === want, `page ${got}, Node ${want}`);
		// Not what subtracting the percentiles gives.
		const ends = `${show(percentile(edited, 5) - percentile(base, 5))} to ${show(percentile(edited, 95) - percentile(base, 95))}`;
		expect(!got.endsWith(ends), 'the range cannot be told from a difference of percentiles');
		return `difference ${got} °C; subtracting percentiles would give ${ends}`;
	});

	await check('explorer-open-pin', 'a pinned edited run opens in the editor as it was, and can be unpinned', async () => {
		const row = page.locator('[data-testid=pins] tr[data-pin]').nth(1);
		await row.getByRole('button', { name: /^Open/ }).click();
		await page.locator('[data-testid=headline][data-edited=true]').waitFor({ timeout: 60_000 });
		await settled();
		await openTable();
		expect((await page.getByTestId('fossil-2050').inputValue()) === '10', await page.getByTestId('fossil-2050').inputValue());
		expect((await text(page.getByTestId('p50'))) === (await text(row.locator('[data-cell=p50]'))), 'the numbers differ from the pinned run');
		await row.getByRole('button', { name: /^Unpin/ }).click();
		await page.waitForFunction(() => document.querySelectorAll('[data-testid=pins] tr[data-pin]').length === 1);
	});

	await check('explorer-pin-failure', 'a pinned run that cannot be made again says so and does not hold up the others', async () => {
		const context = await newContext();
		const other = await open('fair', { context });
		await settled(other);
		for (const [id, label] of [['ssp119', 'SSP1-1.9'], ['ssp126', 'SSP1-2.6']]) {
			await other.getByTestId('scenario').selectOption(id);
			await other.locator(`[data-testid=headline][data-scenario=${id}]`).waitFor({ timeout: 60_000 });
			await settled(other);
			await other.getByTestId('pin').click();
			await other.getByText(`Pinned: ${label}.`).waitFor({ timeout: 60_000 });
		}
		await other.getByTestId('tab-compare').click();
		const rows = other.locator('[data-testid=pins] tr[data-stored=true]');
		await rows.nth(1).waitFor({ timeout: 60_000 });
		const file = '**/emissions_ssp119.csv*';
		await context.route(file, (route) => route.abort());
		await other.reload();
		await settled(other);
		await other.getByTestId('tab-compare').click();
		await rows.nth(0).locator('[data-cell=failure]').waitFor({ timeout: 60_000 });
		const median = async (row, scenario) => {
			const want = show(percentile(warming(run(scenario), 2081, 2100), 50));
			await row.locator('[data-cell=p50]').filter({ hasText: want }).waitFor({ timeout: 60_000 });
			return want;
		};
		const second = await median(rows.nth(1), 'ssp126');
		expect((await text(rows.nth(0).locator('[data-cell=p50]'))) === '–', await text(rows.nth(0)));
		await context.unroute(file);
		await rows.nth(0).getByRole('button', { name: /^Try again/ }).click();
		const first = await median(rows.nth(0), 'ssp119');
		expect((await other.locator('[data-cell=failure]').count()) === 0, 'the message stays');
		await context.close();
		return `SSP1-2.6 ${second} °C while SSP1-1.9 failed, then ${first} °C`;
	});

	await check('explorer-keyboard', 'the tabs move with the arrow keys, and every control has a name', async () => {
		await page.getByTestId('tab-compare').focus();
		await page.keyboard.press('ArrowRight');
		expect((await page.getByTestId('tab-warming').getAttribute('aria-selected')) === 'true', 'the arrow key did not wrap to the first tab');
		const nameless = await page.locator('main').evaluate((main) =>
			[...main.querySelectorAll('button, input, select, [role=slider], [role=img]')]
				.filter((e) => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.labels?.length || e.textContent.trim()))
				.map((e) => e.outerHTML.slice(0, 120))
		);
		expect(nameless.length === 0, nameless.join('\n'));
	});

	await check('explorer-narrow', 'on a phone-sized screen the page does not scroll sideways', async () => {
		const context = await newContext({ viewport: { width: 375, height: 800 } });
		const phone = await open('fair', { context });
		await settled(phone);
		const panel = phone.getByRole('tabpanel');
		// The tab changes before the view's own data arrives. Sensitivity adds its aerosol chart last.
		const views = [
			['warming', panel.getByTestId('ar6-note'), 2],
			['concentrations', panel.locator('[data-testid=concentrations][data-stale=false]'), 4],
			['forcing', panel.locator('[data-testid=forcing][data-stale=false]'), 2],
			['sensitivity', panel.getByRole('img', { name: /Warming against aerosol forcing/ }), 4],
			['compare', panel.getByTestId('no-pins'), 0]
		];
		for (const [id, ready, charts] of views) {
			await phone.getByTestId(`tab-${id}`).click();
			await ready.waitFor({ timeout: 60_000 });
			// PlotArea loads the chart library and measures the width before drawing.
			for (let i = 0; i < charts; i++) await panel.locator('figure').nth(i).getByRole('img').waitFor();
			const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
			expect(over <= 0, `${id}: ${over} px wider than the screen`);
		}
	});
};
