// The energy balance and two-layer pages against direct runs of the same
// WebAssembly modules under Node, and numbers the Rust tests assert.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-ebm/js/wdm-ebm.mjs';
import { instantiate as instantiateFair } from '../../crates/wdm-fair/js/wdm-fair.mjs';

const module = (appDir, name) => readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', `${name}.wasm`));
const number = (text) => Number(text.replace('−', '-').replaceAll(',', ''));
const DOUBLING = 3.93;
/** Per doubling, in the CMIP5 models that the default parameters come from. */
const CMIP5_DOUBLING = 3.45;

/** FaIR's total forcing, median over the members year by year, and its median TCR and warming in 2081–2100, written out apart from the app's own statistics. */
async function fairMedians(appDir, scenario) {
	const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
	const ensemble = (await instantiateFair(module(appDir, 'wdm-fair'))).createEnsemble(pack('species_configs_properties.csv'), pack('calibrated_constrained_parameters.csv'));
	const input = ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack(`emissions_${scenario}.csv`)], forcing: pack('forcing_solar_volcanic.csv') });
	const out = ensemble.run(input);
	const middle = (value) => {
		const sorted = Array.from({ length: out.members }, (_, m) => value(m)).sort((a, b) => a - b);
		const h = (sorted.length - 1) / 2;
		return (sorted[Math.floor(h)] + sorted[Math.ceil(h)]) / 2;
	};
	const over = (values) => values.slice().sort()[(out.members - 1) / 2];
	/** One member's mean over calendar years, each the average of its two ends. */
	const mean = (m, from, to) => {
		let sum = 0;
		for (let y = from; y <= to; y += 1) for (const end of [y, y + 1]) sum += out.temperature[(m * out.timebounds + end - 1750) * LAYERS] / 2;
		return sum / (to - from + 1);
	};
	const LAYERS = out.temperature.length / (out.members * out.timebounds);
	return { tcr: over(out.tcr), late: middle((m) => mean(m, 2081, 2100) - mean(m, 1850, 1900)), forcing: Array.from({ length: out.timebounds }, (_, t) => middle((m) => out.forcingSum[m * out.timebounds + t])) };
}

export default async ({ appDir, check, expect, open, newContext }) => {
	const ebm = await instantiate(module(appDir, 'wdm-ebm'));
	const page = await open('energy-balance');
	const shown = async (p, id) => number(await p.getByTestId(id).textContent());
	const equals = (got, want, what, digits = 2) => expect(got === Number(want.toFixed(digits)), `${what}: page ${got}, direct run ${want}`);
	const settle = () => page.locator('[data-testid=headline][data-ready=true]').waitFor({ timeout: 60_000 });
	/** Set a slider as the keyboard or a pointer would: value, then the input event. */
	const slide = async (p, id, value) => {
		await p.getByTestId(id).fill(String(value));
	};
	/** Wait for the page to show the climate that a direct run with these settings gives. */
	const showsClimate = async (want, what) => {
		await page.waitForFunction((mean) => Math.abs((globalThis.__wdm?.energyBalance?.climate()?.globalMean ?? NaN) - mean) < 1e-9, want.globalMean, { timeout: 20_000 }).catch(async () => {
			throw new Error(`${what}: page ${await page.evaluate(() => globalThis.__wdm.energyBalance.climate()?.globalMean)}, direct run ${want.globalMean}`);
		});
		await settle();
		equals(await shown(page, 'mean'), want.globalMean, `${what}, global mean`);
		expect((await page.getByTestId('climate').getAttribute('data-climate')) === want.climate, `${what}: not ${want.climate}`);
		for (const key of ['insolation', 'reflected', 'absorbed', 'emitted', 'imbalance']) equals(await shown(page, `budget-${key}`), want.budget[key], `${what}, ${key}`);
		equals(await shown(page, 'transport'), Math.max(...want.transport), `${what}, transport`);
		if (want.climate === 'ice-caps') equals(await shown(page, 'ice-line'), want.iceLineNorth, `${what}, ice line`, 1);
	};
	const today = ebm.equilibrium({ start: 'today' });

	await check('ebm-navigation', 'Carbon budget and Kaya come together, then Energy balance and Two-layer', async () => {
		const links = page.getByRole('navigation', { name: 'Pages' }).getByRole('link');
		await links.first().waitFor();
		const names = await links.allTextContents();
		const carbon = names.indexOf('Carbon budget');
		const energy = names.indexOf('Energy balance');
		expect(carbon >= 0 && names[carbon + 1] === 'Kaya' && energy === carbon + 2 && names[energy + 1] === 'Two-layer', names.join(', '));
	});

	await check('ebm-reference', 'the reference climate, its ice line, budget and heat transport equal a direct run', async () => {
		await settle();
		await showsClimate(today, 'reference');
		return `${today.globalMean.toFixed(2)} °C, ice edge ${today.iceLineNorth.toFixed(1)}°`;
	});

	await check('ebm-doubling', 'doubling CO2 warms by what the crate’s test expects: 2.841 °C with an ice cap to lose, 5.35 ln 2 / B without', async () => {
		await slide(page, 'co2', 1);
		await showsClimate(ebm.equilibrium({ params: { co2: 560 }, start: today.temperature }), 'doubled CO2');
		const warming = await page.evaluate(() => {
			const { climate, references } = globalThis.__wdm.energyBalance;
			return climate().globalMean - references().today.globalMean;
		});
		expect(Math.abs(warming - 2.841) < 0.002, `warming ${warming}`);
		equals(await shown(page, 'difference'), warming, 'difference shown');
		const hot = ebm.equilibrium({ start: 'hot' });
		await page.getByTestId('start-hot').check();
		const doubled = ebm.equilibrium({ params: { co2: 560 }, start: hot.temperature });
		await showsClimate(doubled, 'doubled CO2 without ice');
		expect(Math.abs(doubled.globalMean - hot.globalMean - (5.35 * Math.LN2) / 2) < 1e-8, 'without ice the warming is not F/B');
		return `${warming.toFixed(3)} °C`;
	});

	await check('ebm-settings', 'every setting reaches the model', async () => {
		await page.getByTestId('reset').click();
		const params = { solarConstant: 1330, albedoIce: 0.58, albedoMean: 0.31, diffusivity: 0.45 };
		await slide(page, 'solar', 1330);
		await slide(page, 'albedo-ice', 0.58);
		await slide(page, 'albedo-free', 0.31);
		await slide(page, 'diffusivity', 0.45);
		await showsClimate(ebm.equilibrium({ params, start: today.temperature }), 'four settings');
	});

	await check('ebm-memory', 'with “the climate on screen” a snowball stays after the Sun is restored', async () => {
		await page.getByTestId('reset').click();
		await showsClimate(today, 'reset');
		await page.getByTestId('start-carry-on').check();
		await settle();
		await slide(page, 'solar', 1200);
		await page.locator('[data-testid=climate][data-climate=snowball]').waitFor();
		await settle();
		await slide(page, 'solar', 1365.2);
		await showsClimate(ebm.equilibrium({ start: 'snowball' }), 'after the Sun is restored');
	});

	await check('ebm-drag-memory', 'a queued return of the Sun starts from the snowball just reached, which stays busy until the return finishes', async () => {
		await page.getByTestId('reset').click();
		await showsClimate(today, 'before dragging');
		await page.getByTestId('start-carry-on').check();
		await settle();
		const frozen = ebm.equilibrium({ params: { solarConstant: 1200 }, start: today.temperature });
		const restored = ebm.equilibrium({ start: frozen.temperature });
		const trace = await page.evaluateHandle(async () => {
			const sun = document.querySelector('[data-testid=solar]');
			const headline = document.querySelector('[data-testid=headline]');
			const seen = [];
			const observer = new MutationObserver(() => {
				seen.push({ mean: headline.querySelector('[data-testid=mean]').textContent, ready: headline.dataset.ready });
			});
			observer.observe(headline, { subtree: true, childList: true, characterData: true, attributes: true });
			for (const value of ['1200', '1365.2']) {
				sun.value = value;
				sun.dispatchEvent(new Event('input', { bubbles: true }));
				// Let Svelte issue each request without yielding to the worker's message.
				await Promise.resolve();
			}
			return { observer, seen };
		});
		await settle();
		const seen = await trace.evaluate(({ observer, seen }) => {
			observer.disconnect();
			return seen;
		});
		await trace.dispose();
		const cold = seen.filter(({ mean }) => number(mean) === Number(frozen.globalMean.toFixed(2)));
		expect(cold.length > 0 && cold.every(({ ready }) => ready === 'false'), `intermediate headline: ${JSON.stringify(seen)}`);
		await showsClimate(restored, 'return during drag');
	});

	await check('ebm-passage', 'the run in time goes on until it reaches the climate shown, also just past a tipping point', async () => {
		await page.getByTestId('reset').click();
		const chart = page.locator('figure').filter({ hasText: 'How fast it gets there' });
		const took = [];
		// Within years, and after two centuries of creeping ice.
		for (const [sun, least, most] of [[1300, 5, 20], [1258, 100, 320]]) {
			await slide(page, 'solar', sun);
			const want = ebm.equilibrium({ params: { solarConstant: sun }, start: today.temperature });
			await showsClimate(want, `sunlight ${sun}`);
			const text = (await chart.textContent()).replaceAll('−', '-');
			const [, end, years] = text.match(/to (-?[\d.]+) °C after (\d+) years/) ?? [];
			expect(Math.abs(Number(end) - want.globalMean) < 0.1001, `at ${sun} the chart ends at ${end} °C, the climate shown is ${want.globalMean}`);
			const settled = Number(await page.getByTestId('passage').getAttribute('data-settled'));
			expect(settled > least && settled <= most && settled <= Number(years), `at ${sun} settled after ${settled} of ${years} years`);
			const direct = ebm.transient({ params: { solarConstant: sun }, start: today.temperature, stepYears: 0.05, steps: Number(years) * 20 }).history;
			expect(Math.abs(direct.globalMean[Math.round(settled * 20)] - want.globalMean) < 0.05, 'a direct run is not there yet');
			expect(Math.abs(direct.globalMean[Math.round(settled * 20) - 1] - want.globalMean) >= 0.05, 'a direct run is there sooner');
			took.push(`${settled.toFixed(1)} years at ${sun}`);
		}
		return took.join(', ');
	});

	const sweepDone = () => page.locator('[data-testid=sweep-status][data-state=ready]').waitFor({ timeout: 60_000 });
	const tippings = () => page.getByTestId('tippings').locator('tbody tr').evaluateAll((rows) => rows.map((r) => ({ at: Number(r.dataset.at), text: r.innerText })));
	const sameTippings = async (want) => {
		const got = await tippings();
		expect(got.length === want.length, `${got.length} tipping points, expected ${want.length}`);
		want.forEach((t, i) => expect(Math.abs(got[i].at - t.at) < 1e-9 * t.at, `${got[i].at} against ${t.at}`));
		return got;
	};

	await check('ebm-sweep', 'the hysteresis loop and its three tipping points equal a direct sweep; the thaw is where climlab’s documentation has it', async () => {
		await page.getByTestId('reset').click();
		await sweepDone();
		const want = ebm.sweep({ first: 1900, last: 1100, start: 'hot' });
		const got = await sameTippings(want.tippings);
		for (const [i, t] of want.tippings.entries()) expect(got[i].text.includes(`${t.at.toFixed(1)} W`), `row ${i}: ${got[i].text}`);
		expect(want.tippings[2].at > 1830 && want.tippings[2].at < 1845, `thaw at ${want.tippings[2].at}`);
		const legs = await page.evaluate(() => {
			const { run } = globalThis.__wdm.energyBalance.sweep();
			return [Array.from(run.out.globalMean), Array.from(run.back.globalMean)];
		});
		[want.out, want.back].forEach((leg, k) => leg.globalMean.forEach((v, i) => expect(Math.abs(legs[k][i] - v) < 1e-9, `leg ${k}, point ${i}`)));
		return want.tippings.map((t) => t.at.toFixed(1)).join(', ');
	});

	await check('ebm-sweep-held', 'a solar sweep at 560 ppm keeps its own CO₂ label when the slider moves again', async () => {
		await page.getByTestId('reset').click();
		await slide(page, 'co2', 1);
		const outdated = page.locator('[data-testid=sweep-status][data-state=outdated]');
		await outdated.waitFor();
		await page.getByTestId('sweep-run').click();
		await sweepDone();
		const want = ebm.sweep({ params: { co2: 560 }, variable: 'solarConstant', first: 1900, last: 1100, start: 'hot' });
		await sameTippings(want.tippings);
		const held = await page.getByTestId('sweep-held').innerText();
		expect(/\b560 ppm\b/.test(held), held);
		await slide(page, 'co2', 0);
		await outdated.waitFor();
		expect((await page.getByTestId('sweep-held').innerText()) === held, 'the old sweep now names the live slider value');
		return want.tippings.map((t) => t.at.toFixed(1)).join(', ');
	});

	await check('ebm-sweep-starts', 'from a snowball, from ice caps and with CO2 the sweeps equal direct ones', async () => {
		const run = async (select, want) => {
			await page.getByTestId('sweep-variable').selectOption(select.variable);
			await page.getByTestId('sweep-start').selectOption(select.start);
			expect((await page.getByTestId('sweep-status').getAttribute('data-state')) === 'outdated', 'the old sweep is not marked out of date');
			await page.getByTestId('sweep-run').click();
			await sweepDone();
			await sameTippings(ebm.sweep(want).tippings);
		};
		await run({ variable: 'solarConstant', start: 'snowball' }, { first: 1100, last: 1900, start: 'snowball' });
		await run({ variable: 'solarConstant', start: 'small-cap' }, { first: 1340, last: 1400, start: 'today' });
		await run({ variable: 'co2', start: 'ice-free' }, { variable: 'co2', first: 5_000_000, last: 5, start: 'hot' });
		const held = await page.getByTestId('sweep-held').innerText();
		expect(/\b1,?365\.2 W m⁻²/.test(held), held);
	});

	await check('ebm-accessible', 'sliders are labelled, say their value in words and move with the keyboard; charts have data tables', async () => {
		const sun = page.getByRole('slider', { name: 'Solar constant' });
		await sun.focus();
		const before = Number(await sun.inputValue());
		await page.keyboard.press('ArrowRight');
		expect(Math.abs(Number(await sun.inputValue()) - before - 0.1) < 1e-6, 'the arrow key does not move the slider');
		expect(/W m⁻²/.test(await sun.getAttribute('aria-valuetext')), 'no value text');
		const chart = page.locator('figure').filter({ hasText: 'Temperature by latitude' });
		await chart.getByText('Data table').click();
		await chart.locator('tbody tr').nth(179).waitFor();
		expect((await chart.locator('tbody tr').count()) === 180, 'the table does not have 180 latitudes');
	});

	await check('ebm-sweep-overflow', 'a solar sweep from 1 to 1e308 reports the error and makes no climate claim', async () => {
		await page.getByTestId('sweep-variable').selectOption('solarConstant');
		await page.getByTestId('sweep-start').selectOption('ice-free');
		// Submit the second sweep before the worker can answer the first.
		const trace = await page.evaluateHandle(async () => {
			const status = document.querySelector('[data-testid=sweep-status]');
			const states = [];
			const observer = new MutationObserver(() => states.push(status.dataset.state));
			observer.observe(status, { attributeFilter: ['data-state'] });
			const button = document.querySelector('[data-testid=sweep-run]');
			button.click();
			await Promise.resolve();
			for (const [end, value] of [['low', '1'], ['high', '1e308']]) {
				const input = document.querySelector(`[data-testid=sweep-${end}]`);
				input.value = value;
				input.dispatchEvent(new Event('input', { bubbles: true }));
			}
			await Promise.resolve();
			button.click();
			return { states, observer };
		});
		const sweep = page.locator('section[aria-labelledby=sweep-heading]');
		const error = sweep.getByTestId('sweep-error');
		await error.waitFor();
		const states = await trace.evaluate(({ observer, states }) => {
			observer.disconnect();
			return states;
		});
		await trace.dispose();
		expect(states.join(',') === 'running,idle', `overlapping sweep states: ${states.join(',')}`);
		expect((await error.innerText()).includes('too large to compute with'), await error.innerText());
		expect((await sweep.locator('figure, table, [data-testid=sweep-held]').count()) === 0, 'the failed sweep has results');
		expect(!/None in this range|climate stayed|NaN|Infinity/i.test(await sweep.innerText()), 'the failed sweep claims a climate');
	});

	// ---- the two-layer page ----

	const layers = await open('two-layer');
	const years = Array.from({ length: 301 }, (_, i) => i);
	/** Compare every number on the page with a direct run. */
	const showsRun = async (want, forcing, index, feedback, what) => {
		await layers.waitForFunction((v) => Math.abs((globalThis.__wdm?.twoLayer?.shown()?.run.surface[v.index] ?? NaN) - v.surface) < 1e-9, { index, surface: want.surface[index] }, { timeout: 60_000 }).catch(() => {
			throw new Error(`${what}: the page never showed the direct run`);
		});
		equals(await shown(layers, 'ecs'), want.ecs, `${what}, ECS`);
		equals(await shown(layers, 'tcr'), want.tcr, `${what}, TCR`);
		// Both are proportional to the forcing of a doubling.
		equals(await shown(layers, 'ecs-cmip5'), (want.ecs * CMIP5_DOUBLING) / DOUBLING, `${what}, ECS with the forcing of CMIP5`);
		equals(await shown(layers, 'tcr-cmip5'), (want.tcr * CMIP5_DOUBLING) / DOUBLING, `${what}, TCR with the forcing of CMIP5`);
		equals(await shown(layers, 'fast-time'), want.fastTime, `${what}, fast time`, 1);
		equals(await shown(layers, 'slow-time'), want.slowTime, `${what}, slow time`, 0);
		for (const key of ['surface', 'deep', 'fast', 'slow', 'imbalance']) equals(await shown(layers, `at-${key}`), want[key][index], `${what}, ${key}`);
		equals(await shown(layers, 'at-committed'), forcing[index] / feedback - want.surface[index], `${what}, committed`);
	};

	await check('two-layer-step', 'a step: response, ECS, TCR, time scales and committed warming equal a direct run and the closed form', async () => {
		const forcing = years.map(() => DOUBLING);
		const want = ebm.twoLayer({ forcing, doublingForcing: DOUBLING });
		await showsRun(want, forcing, 100, 1.13, 'step');
		expect(/\byear 0\b/i.test(await layers.getByTestId('detail-baseline').innerText()), 'the step table omits year 0');
		const closed = (DOUBLING / 1.13) * (1 - want.fastShare * Math.exp(-100 / want.fastTime) - want.slowShare * Math.exp(-100 / want.slowTime));
		expect(Math.abs(want.surface[100] - closed) < 1e-12, `closed form ${closed}`);
		// What the crate's test expects of the CMIP5 mean with its own forcing.
		expect((await shown(layers, 'ecs-cmip5')) === 3.05 && (await shown(layers, 'tcr-cmip5')) === 1.88, 'not the ECS and TCR of the CMIP5 mean');
		return `ECS ${want.ecs.toFixed(2)}, TCR ${want.tcr.toFixed(2)}`;
	});

	await check('two-layer-ramp', 'a ramp with every parameter changed equals a direct run; year 70 of a doubling is the TCR', async () => {
		await layers.getByTestId('scenario-ramp').check();
		const forcing = years.map((t) => DOUBLING * Math.min(t / 70, 1));
		const plain = ebm.twoLayer({ forcing, doublingForcing: DOUBLING });
		await slide(layers, 'inspect', 70);
		await showsRun(plain, forcing, 70, 1.13, 'ramp');
		expect(/\byear 0\b/i.test(await layers.getByTestId('detail-baseline').innerText()), 'the ramp table omits year 0');
		expect(Math.abs(plain.surface[70] - plain.tcr) < 1e-12, 'year 70 is not the TCR');
		const params = { feedback: 0.9, exchange: 0.6, surfaceCapacity: 8.2, deepCapacity: 120, efficacy: 1.28 };
		for (const [id, value] of [['feedback', 0.9], ['exchange', 0.6], ['surface-capacity', 8.2], ['deep-capacity', 120], ['efficacy', 1.28]]) await slide(layers, id, value);
		await showsRun(ebm.twoLayer({ params, forcing, doublingForcing: DOUBLING }), forcing, 70, 0.9, 'ramp, changed');
		await layers.getByTestId('reset').click();
	});

	await check('two-layer-fair', 'with FaIR’s forcing of the session’s scenario it equals a direct run on the median, and is within 20% of FaIR', async () => {
		await layers.getByTestId('scenario-fair').check();
		await layers.locator('[data-testid=status][data-scenario=fair]').waitFor({ timeout: 60_000 });
		const { forcing, tcr, late } = await fairMedians(appDir, 'ssp245');
		// Start at the shared default and verify the original 2100 case as well.
		expect((await layers.getByTestId('inspect').inputValue()) === '2050', 'shared calendar year');
		await showsRun(ebm.twoLayer({ forcing, doublingForcing: DOUBLING }), forcing, 300, 1.13, 'FaIR forcing, shared default');
		await slide(layers, 'inspect', 2100);
		await showsRun(ebm.twoLayer({ forcing, doublingForcing: DOUBLING }), forcing, 350, 1.13, 'FaIR forcing');
		const baseline = await layers.getByTestId('detail-baseline').innerText();
		expect(baseline.includes('1750') && baseline.includes('1850–1900'), baseline);
		expect((await layers.getByTestId('fair-line').getAttribute('data-path')) === 'ssp245', 'not the session’s scenario');
		// The slider itself, not only its label: its range changes with the scenario.
		expect((await layers.getByTestId('inspect').inputValue()) === '2100', 'the year slider is not at 2100');
		const [mine, theirs] = [await shown(layers, 'mine'), await shown(layers, 'theirs')];
		equals(await shown(layers, 'fair-tcr'), tcr, 'FaIR’s median TCR');
		equals(theirs, late, 'FaIR’s median warming');
		// 2.53 °C is what the FaIR crate prints for SSP2-4.5 in 2081–2100.
		expect(theirs === 2.53, `FaIR shows ${theirs}`);
		expect(Math.abs(mine / theirs - 1) < 0.2, `${mine} against ${theirs}`);
		return `${mine} against ${theirs} °C; FaIR’s median TCR ${tcr.toFixed(2)}`;
	});

	await check('two-layer-session', 'a scenario chosen on the FaIR page is the one used here', async () => {
		await layers.getByRole('link', { name: 'FaIR page' }).click();
		await layers.getByTestId('scenario').selectOption('ssp126');
		await layers.locator('[data-testid=headline][data-scenario=ssp126]').waitFor({ timeout: 60_000 });
		await layers.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Two-layer' }).click();
		await layers.getByTestId('scenario-fair').check();
		await layers.locator('[data-testid=fair-line][data-path=ssp126]').waitFor({ timeout: 60_000 });
	});

	await check('two-layer-same-median', 'FaIR’s warming is the number the FaIR page shows, also where the mean of yearly medians rounds differently', async () => {
		await layers.getByRole('link', { name: 'FaIR page' }).click();
		await layers.getByTestId('scenario').selectOption('ssp585');
		await layers.locator('[data-testid=headline][data-scenario=ssp585]').waitFor({ timeout: 60_000 });
		const there = await shown(layers, 'p50');
		await layers.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Two-layer' }).click();
		await layers.getByTestId('scenario-fair').check();
		await layers.locator('[data-testid=fair-line][data-path=ssp585]').waitFor({ timeout: 60_000 });
		const here = await shown(layers, 'theirs');
		expect(here === there, `${here} here, ${there} on the FaIR page`);
		equals(here, (await fairMedians(appDir, 'ssp585')).late, 'FaIR’s median warming');
		return `${here} °C`;
	});

	await check('two-layer-fair-fails', 'while FaIR runs the results stay whole and are marked as the earlier ones; if it fails they go, and choosing it again retries', async () => {
		const context = await newContext();
		let answer;
		const asked = new Promise((resolve) => {
			void context.route(/wdm-fair.*\.wasm/, async (route) => {
				resolve();
				await new Promise((go) => (answer = go));
				await route.fulfill({ status: 500, body: 'no' });
			});
		});
		const page = await open('two-layer', { context });
		const status = page.getByTestId('status');
		await page.locator('[data-testid=status][data-scenario=step]').waitFor({ timeout: 60_000 });
		await page.getByTestId('scenario-fair').check();
		await asked;
		expect(/Running FaIR.*forcing chosen before/s.test(await status.textContent()), `status while waiting: ${await status.textContent()}`);
		const year = async () => [await page.getByTestId('inspect').inputValue(), await page.getByTestId('inspect').getAttribute('aria-valuetext'), (await page.getByTestId('detail').locator('caption').textContent()).match(/\d+/)[0]];
		expect((await year()).join() === '100,100,100', `years while waiting: ${await year()}`);
		expect(/\byear 0\b/i.test(await page.getByTestId('detail-baseline').innerText()), 'the step lost its baseline before FaIR answered');
		answer();
		await page.getByTestId('failure').waitFor({ timeout: 60_000 });
		expect((await page.getByRole('alert').textContent()).includes('FaIR could not run'), 'the failure is not announced');
		expect((await status.textContent()).trim() === '', `status after the failure: ${await status.textContent()}`);
		expect((await page.getByTestId('results').count()) === 0, 'results of the step are shown as FaIR’s');
		await page.getByTestId('scenario-step').check();
		await page.getByTestId('results').waitFor();
		expect((await year()).join() === '100,100,100', `years after going back: ${await year()}`);
		await context.unroute(/wdm-fair.*\.wasm/);
		await page.getByTestId('scenario-fair').check();
		await page.getByTestId('fair-line').waitFor({ timeout: 60_000 });
		expect((await year()).join() === '2050,2050,2050', `shared year with FaIR’s forcing: ${await year()}`);
		await slide(page, 'inspect', 2100);
		expect((await year()).join() === '2100,2100,2100', `years with FaIR’s forcing: ${await year()}`);
	});
};
