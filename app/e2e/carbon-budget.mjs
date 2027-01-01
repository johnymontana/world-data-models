// The carbon budget and Kaya pages, against the packs read here with a separate
// reader, and the FaIR cross-check against a direct run of the module in Node.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

export default async ({ appDir, check, expect, newContext, open }) => {
	const pack = (path) => readFileSync(join(appDir, '..', 'packs', path), 'utf8');
	const table = (path) =>
		pack(path)
			.trim()
			.split('\n')
			.slice(1)
			.map((line) => line.split(','));
	const budgets = JSON.parse(pack('ar6-budgets/budgets.json'));
	/** year -> [fossil, land use] */
	const world = new Map(table('emissions-history/global.csv').map(([y, f, l]) => [Number(y), [Number(f), Number(l)]]));
	const total = (y) => world.get(y)[0] + world.get(y)[1];
	const between = (a, b) => {
		let t = 0;
		for (let y = a; y <= b; y += 1) t += total(y);
		return t;
	};
	const number = (text) => Number(text.replace(/[+,\s]/g, '').replace('−', '-'));
	const shown = async (page, id) => number(await page.getByTestId(id).first().textContent());
	const equal = (got, want, digits, what) => expect(got.toFixed(digits) === want.toFixed(digits), `${what}: page ${got}, expected ${want.toFixed(digits)}`);

	const page = await open('carbon-budget');
	await page.getByTestId('remaining').waitFor();
	const settled = () => page.locator('[data-testid=fair-status][data-status=ready]').waitFor({ timeout: 90_000 });
	const slide = (id, value) =>
		page.getByTestId(id).evaluate((el, v) => {
			el.value = String(v);
			el.dispatchEvent(new Event('input', { bubbles: true }));
		}, value);

	await check('budget-numbers', 'every limit and likelihood shows the assessed budget less the emissions in the pack, and the year it runs out', async () => {
		const spent = between(2020, 2026);
		equal(await shown(page, 'spent'), spent, 0, 'emitted since 2020');
		let compared = 0;
		for (const limit of ['1.5', '1.7', '2.0']) {
			for (const [i, likelihood] of budgets.likelihoods.entries()) {
				await page.getByTestId('limit').selectOption(limit);
				await page.getByTestId('likelihood').selectOption(String(likelihood));
				const [ar6, update] = budgets.assessments.map((a) => a.budgets[limit][i]);
				equal(await shown(page, 'assessed'), ar6, 0, 'assessed');
				equal(await shown(page, 'remaining'), ar6 - spent, 0, `${limit} at ${likelihood} %`);
				equal(await shown(page, 'updated'), update - total(2026), 0, `update, ${limit} at ${likelihood} %`);
				equal(await shown(page, 'runs-out'), Math.floor(2027 + (ar6 - spent) / total(2026)), 0, 'runs out');
				// What the page says about the update must hold for the numbers beside it.
				const claim = await page.getByTestId('revision').textContent();
				expect((update - total(2026) < ar6 - spent) === /is lower/.test(claim), `${limit} at ${likelihood} %: "${claim}"`);
				if (likelihood === 50) expect(update - total(2026) < ar6 - spent, `at 50 %, the update is not below AR6 for ${limit}`);
				compared += 1;
			}
		}
		const cells = await page.getByTestId('budget-table').locator('tbody tr').nth(1).locator('td.num').allTextContents();
		const want = budgets.assessments[1].budgets['1.5'].map((b) => (b - total(2026)).toFixed(0));
		expect(cells.map(number).join() === want.join(), `${cells} against ${want}`);
		await page.getByTestId('limit').selectOption('1.5');
		await page.getByTestId('likelihood').selectOption('50');
		return `${compared} combinations; 1.5 °C at 50 %: ${await shown(page, 'remaining')} GtCO2, out in ${await shown(page, 'runs-out')}`;
	});

	await check('budget-caveats', 'every uncertainty in the notes of Table SPM.2 is listed, as covered by the likelihood or not', async () => {
		const u = budgets.ar6_uncertainties;
		const items = await page.getByTestId('uncertainties').getByRole('listitem').allTextContents();
		const has = (item, ...values) => values.every((v) => items[item].includes(`±${v})`));
		expect(/^\s*Partly covered/.test(items[0]) && has(0, u.historical_warming, u.non_co2_forcing_and_response), items[0]);
		expect(/^\s*Not covered/.test(items[1]) && has(1, u.zero_emissions_commitment, u.recent_emissions), items[1]);
		expect(new RegExp(`by ${u.non_co2_mitigation} or\\s+more`).test(items[2]), items[2]);
	});

	// ---- FaIR, run here ----
	const scenarioPack = (name) => pack(`scenarios/${name}`);
	const fair = await instantiate(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm')));
	const ensemble = fair.createEnsemble(scenarioPack('species_configs_properties.csv'), scenarioPack('calibrated_constrained_parameters.csv'));
	const percentile = (values, p) => {
		const sorted = [...values].sort((a, b) => a - b);
		const h = ((sorted.length - 1) * p) / 100;
		const low = Math.floor(h);
		return sorted[low] + (h - low) * (sorted[Math.ceil(h)] - sorted[low]);
	};
	/** Each member's highest warming over 2027–2100, with CO2 from the pack for 2022–2026 and from `future(year)` after. */
	function peaks(scenario, future) {
		const rows = scenarioPack(`emissions_${scenario}.csv`).trim().split('\n');
		const head = rows[0].split(',');
		const [ffi, afolu] = ['CO2 FFI', 'CO2 AFOLU'].map((s) => head.indexOf(s));
		const edited = rows.map((line, i) => {
			if (i === 0) return line;
			const cells = line.split(',');
			const y = Math.floor(Number(cells[0]));
			const [fossil, land] = world.get(y) ?? world.get(2026).map((v) => (v / total(2026)) * future(y));
			cells[ffi] = String(fossil);
			cells[afolu] = String(land);
			return cells.join(',');
		});
		const input = ensemble.createScenario({ emissions: [scenarioPack('emissions_historical.csv'), edited.join('\n')], forcing: scenarioPack('forcing_solar_volcanic.csv') });
		const out = ensemble.run(input);
		input.free();
		const at = (m, y) => out.temperature[(m * out.timebounds + y - 1750) * out.layers];
		return Array.from({ length: out.members }, (_, m) => {
			let base = 0;
			for (let y = 1850; y <= 1900; y += 1) base += (at(m, y) + at(m, y + 1)) / 2 / 51;
			let top = -Infinity;
			for (let y = 2027; y <= 2100; y += 1) top = Math.max(top, at(m, y) - base);
			return top;
		});
	}
	const warmingNow = Number(table('emissions-history/warming.csv').at(-1)[4]);
	async function compare(scenario, future) {
		await settled();
		let co2 = 0;
		for (let y = 2027; y <= 2100; y += 1) co2 += future(y);
		equal(await shown(page, 'path-total'), co2, 0, 'path total');
		const ahead = (total(2025) / 2 + total(2026) + co2) / 1000;
		equal(await shown(page, 'tcre-peak'), warmingNow + 0.45 * ahead, 2, 'TCRE peak');
		const range = (await page.getByTestId('tcre-range').textContent()).split(' to ').map(number);
		equal(range[0], warmingNow + 0.27 * ahead, 2, 'TCRE low');
		equal(range[1], warmingNow + 0.63 * ahead, 2, 'TCRE high');
		const members = peaks(scenario, future);
		equal(await shown(page, 'fair-peak'), percentile(members, 50), 2, 'FaIR peak');
		const spread = (await page.getByTestId('fair-range').textContent()).split(' to ').map(number);
		equal(spread[0], percentile(members, 17), 2, 'FaIR p17');
		equal(spread[1], percentile(members, 83), 2, 'FaIR p83');
		const below = Number((await page.getByTestId('below').textContent()).replace('%', ''));
		equal(below, (100 * members.filter((p) => p <= 1.5).length) / members.length, 0, 'members below the limit');
		return `${scenario}: ${co2.toFixed(0)} GtCO2, TCRE ${await shown(page, 'tcre-peak')} °C, FaIR ${await shown(page, 'fair-peak')} °C [${spread}], ${below} % below 1.5 °C`;
	}

	await check('budget-fair', 'peak warming by TCRE and by FaIR for the default path equal a direct calculation and a direct run', () =>
		compare('ssp126', (y) => Math.max(0, (total(2026) * (2050 - y)) / 24)));

	await check('budget-warming-headline', 'the yearly series is named for what it is, and the paper’s headline is beside it with its range, under the name the observations page uses', async () => {
		const pageText = (p) => p.locator('main').evaluate((main) => main.textContent.replace(/\s+/g, ' '));
		const headline = JSON.parse(pack('emissions-history/warming-headline.json'));
		equal(await shown(page, 'headline-best'), headline.best, 2, 'headline');
		const range = (await page.getByTestId('headline-range').textContent()).split(' to ').map(number);
		expect(range.join() === headline.likely.join(), `range ${range}, expected ${headline.likely}`);
		const said = (await page.getByTestId('warming-headline').textContent()).replace(/\s+/g, ' ');
		expect(said.includes(headline.definition) && said.includes(`${warmingNow.toFixed(2)} °C in 2025`), said);
		// Only the charts need every year. The estimate takes the last value.
		expect(said.includes(`The TCRE estimate starts from its last value, ${warmingNow.toFixed(2)} °C`), said);
		// Both charts that draw the series. The FaIR one is there once the ensemble has run.
		await settled();
		const named = await page.getByRole('figure').filter({ hasText: 'Human-induced warming, mean of three attribution methods' }).count();
		expect(named === 2, `${named} charts name the series`);

		const observations = await open('observations');
		const quoted = observations.getByTestId('human-induced');
		await quoted.waitFor({ timeout: 30_000 });
		const there = (await quoted.textContent()).replace(/\s+/g, ' ');
		const likely = `${headline.best.toFixed(2)} °C, likely range ${headline.likely.map((v) => v.toFixed(1)).join(' to ')} °C`;
		for (const text of ['Human-induced warming', headline.definition, likely]) {
			expect(there.includes(text), `/observations does not say "${text}": ${there}`);
			expect((await pageText(page)).includes(text), `/carbon-budget does not say "${text}"`);
		}
		await observations.close();
		return `${headline.best} °C [${range}], beside ${warmingNow.toFixed(2)} °C`;
	});

	/** Every sentence, label and description in the page that gives the value of the series, or names it. */
	const aboutTheSeries = (p) =>
		p.locator('main').evaluate((main, value) => {
			const texts = [...main.querySelectorAll('p, li, td, th, caption, figure, figure *, [aria-label]')].flatMap((el) => [el.textContent, el.getAttribute('aria-label') ?? '']);
			// Keep labels such as “Assessed warming: 1.38 °C” with their value, including across a semicolon.
			const sentences = texts.flatMap((t) => t.replace(/\s+/g, ' ').split(/\. /));
			return [...new Set(sentences.filter((s) => s.includes(value) || /human-induced warming/i.test(s)))];
		}, warmingNow.toFixed(2));
	await check('budget-not-assessed', 'no text on either page calls the mean of the three methods assessed', async () => {
		const kaya = await open('kaya');
		await kaya.getByTestId('change').waitFor();
		const found = { 'carbon-budget': await aboutTheSeries(page), kaya: await aboutTheSeries(kaya) };
		await kaya.close();
		// The check must have something to read.
		expect(found['carbon-budget'].some((s) => s.includes(warmingNow.toFixed(2))), 'the value of the series is not on the page');
		for (const [name, sentences] of Object.entries(found)) {
			const wrong = sentences.filter((s) => /assess/i.test(s));
			expect(wrong.length === 0, `/${name}: ${wrong.join(' | ')}`);
		}
		expect(!/the assessed one/.test(await page.locator('main').textContent()), 'the page speaks of "the assessed one"');
		return `${found['carbon-budget'].length} and ${found.kaya.length} sentences or labels read`;
	});

	await check('budget-fair-edited', 'the same for an exponential path that starts in 2030 and ends in 2070, with other gases from SSP2-4.5', async () => {
		await page.getByLabel('Equal percentages (exponential)').check();
		await slide('net-zero', 2070);
		await slide('cuts-from', 2030);
		await page.getByTestId('scenario').selectOption('ssp245');
		await page.locator('[data-testid=fair-status][data-status=running]').waitFor();
		const text = await page.getByRole('columnheader', { name: /SSP2-4\.5/ }).waitFor({ timeout: 90_000 }).then(() => compare('ssp245', (y) => (y >= 2070 ? 0 : y < 2030 ? total(2026) : total(2026) * 0.05 ** ((y - 2029) / 41))));
		const main = await page.locator('main').innerText();
		expect(!/NaN|undefined|– W m/.test(main), 'a number is missing on the page');
		return text;
	});

	await check('budget-overtaken', 'a result for an older sketch that arrives while a newer one is settling is not shown as current', async () => {
		const context = await newContext();
		// Answers from the worker can be held back here, so that one arrives at the worst moment.
		await context.addInitScript(() => {
			const held = [];
			window.worker = {
				hold: false,
				held,
				release: () => {
					window.worker.hold = false;
					for (const [target, data] of held.splice(0)) target.dispatchEvent(new MessageEvent('message', { data }));
				}
			};
			window.Worker = class extends Worker {
				constructor(...args) {
					super(...args);
					// Added first, so it runs before the app's own listener.
					this.addEventListener('message', (event) => {
						if (!window.worker.hold) return;
						event.stopImmediatePropagation();
						held.push([this, event.data]);
					});
				}
			};
		});
		const slow = await open('carbon-budget', { context });
		const ready = () => slow.locator('[data-testid=fair-status][data-status=ready]').waitFor({ timeout: 90_000 });
		const slideTo = (netZero) => {
			const el = document.querySelector('[data-testid=net-zero]');
			el.value = String(netZero);
			el.dispatchEvent(new Event('input', { bubbles: true }));
		};
		await ready();
		await slow.evaluate(() => (window.worker.hold = true));
		await slow.evaluate(slideTo, 2030);
		await slow.waitForFunction(() => window.worker.held.length > 0, null, { timeout: 90_000 });
		await slow.evaluate(slideTo, 2100);
		const between = await slow.evaluate(async () => {
			window.worker.release();
			// Well inside the 200 ms the page waits for the slider to rest.
			await new Promise((done) => setTimeout(done, 50));
			return document.querySelector('[data-testid=fair-status]').dataset.status;
		});
		expect(between === 'running', `the status is "${between}" when the older result arrives`);
		await ready();
		const members = peaks('ssp126', (y) => (total(2026) * (2100 - y)) / 74);
		equal(await shown(slow, 'fair-peak'), percentile(members, 50), 2, 'FaIR peak of the newer sketch');
		return `FaIR ${await shown(slow, 'fair-peak')} °C for net zero in 2100`;
	});

	await check('budget-charts', 'four charts have a text alternative and a data table, and the cumulative table ends at the path total', async () => {
		expect((await page.getByRole('img').count()) === 4, `${await page.getByRole('img').count()} charts`);
		const figure = page.getByRole('figure').nth(1);
		await figure.locator('summary').click();
		// The table is built only once it is opened.
		await figure.getByRole('table').waitFor();
		const cells = await figure.getByRole('row').last().getByRole('cell').allTextContents();
		equal(number(cells[0]), await shown(page, 'path-total'), 0, 'last row');
	});

	await check('budget-keyboard', 'the sliders answer to the arrow keys', async () => {
		await page.getByLabel(/Net zero CO₂ in/).focus();
		await page.keyboard.press('ArrowRight');
		await page.getByLabel('Net zero CO₂ in 2071').waitFor();
	});

	// ---- Kaya ----
	const kaya = await open('kaya');
	await kaya.getByTestId('change').waitFor();
	const rows = table('emissions-history/countries.csv');
	const row = (code, y) => rows.find((r) => r[0] === code && Number(r[1]) === y).slice(2).map((c) => (c === '' ? NaN : Number(c)));
	const factors = ([people, gdp, energy, co2]) => [people, gdp / people, energy / gdp, co2 / energy];
	const names = ['population', 'affluence', 'energyIntensity', 'carbonIntensity'];

	await check('kaya-decomposition', 'the four effects equal LMDI-I worked out here from the pack, for the world, the EU, India and the United States', async () => {
		const seen = [];
		for (const code of ['WLD', 'EU27', 'IND', 'USA']) {
			await kaya.getByTestId('country').selectOption(code);
			const first = Number(await kaya.getByTestId('first').inputValue());
			const second = Number(await kaya.getByTestId('second').inputValue());
			const [a, b] = [row(code, first), row(code, second)];
			const weight = (b[3] - a[3]) / Math.log(b[3] / a[3]);
			const [fa, fb] = [factors(a), factors(b)];
			let parts = 0;
			for (const [i, name] of names.entries()) {
				const want = weight * Math.log(fb[i] / fa[i]);
				parts += want;
				equal(await shown(kaya, `effect-${name}`), want, 0, `${code} ${name}`);
			}
			equal(await shown(kaya, 'change'), b[3] - a[3], 0, `${code} change`);
			expect(Math.abs(parts - (b[3] - a[3])) < 1e-6, 'the parts do not add up');
			seen.push(`${code} ${first}–${second} ${(b[3] - a[3]).toFixed(0)} Mt`);
		}
		return seen.join(', ');
	});

	await check('kaya-years', 'a country with a short record does not change the years asked for when another is chosen', async () => {
		const years = async () => [await kaya.getByTestId('first').inputValue(), await kaya.getByTestId('second').inputValue()].join('–');
		await kaya.getByTestId('country').selectOption('SRB');
		expect((await years()) === '2006–2022', await years());
		await kaya.getByTestId('country').selectOption('IND');
		expect((await years()) === '1990–2022', await years());
		await kaya.getByTestId('first').selectOption('2000');
		await kaya.getByTestId('country').selectOption('BRA');
		expect((await years()) === '2000–2022', await years());
	});

	await check('kaya-projection', 'the projection follows the growth rates typed, and is compared with the budget of the other page', async () => {
		await kaya.getByTestId('country').selectOption('WLD');
		const typed = [0.8, 1.5, -2.5, -3];
		for (const [i, name] of names.entries()) await kaya.getByTestId(`rate-${name}`).fill(String(typed[i]));
		const step = typed.reduce((p, r) => p * (1 + r / 100), 1);
		equal(await shown(kaya, 'combined'), 100 * (step - 1), 2, 'combined growth');
		const at = (y) => (row('WLD', 2025)[3] / 1000) * step ** (y - 2025);
		let sum = 0;
		for (let y = 2027; y <= 2050; y += 1) sum += at(y);
		equal(await shown(kaya, 'projected-total'), sum, 1, 'projected total');
		const left = 500 - between(2020, 2026);
		equal(await shown(kaya, 'share'), (100 * sum) / left, 1, 'share of the budget');
		let [y, used] = [2026, 0];
		while (used <= left) used += at((y += 1));
		equal(await shown(kaya, 'passed-in'), y, 0, 'year the budget is passed');
		return `${sum.toFixed(1)} GtCO2 over 2027–2050, ${((100 * sum) / left).toFixed(0)} % of ${left.toFixed(0)}; passed in ${y}`;
	});

	await check('kaya-rates', 'a rate that is missing or beyond ±20 % a year is refused with a message, and nothing is projected', async () => {
		const field = kaya.getByTestId('rate-population');
		const message = kaya.locator('#bad-rates');
		for (const bad of ['-250', '-150', '-100', '1000', '1e9', '']) {
			await field.fill(bad);
			expect(/from −20 to 20 for Population/.test(await message.textContent()), `"${bad}": ${await message.textContent()}`);
			expect((await field.getAttribute('aria-invalid')) === 'true', `"${bad}" is not marked invalid`);
			expect((await kaya.getByTestId('projected-total').count()) === 0, `"${bad}" is projected`);
		}
		await field.fill('0.8');
		await kaya.getByTestId('projected-total').waitFor();
		expect((await message.textContent()).trim() === '', await message.textContent());
	});

	await check('kaya-every-country', 'every country in the pack can be chosen, none shows a missing number in the table, and CO2 per energy above that of coke is flagged', async () => {
		const coal = Math.max(...table('emissions-history/coal.csv').map((r) => Number(r[2])));
		let flagged = 0;
		// An earlier check asked for 2000; ask for 1990 again, which every country then starts from or near.
		await kaya.getByTestId('country').selectOption('IND');
		await kaya.getByTestId('first').selectOption('1990');
		const codes = await kaya.getByTestId('country').locator('option').evaluateAll((options) => options.map((o) => o.value));
		expect(codes.length === table('emissions-history/names.csv').length, `${codes.length} countries`);
		for (const code of codes) {
			await kaya.getByTestId('country').selectOption(code);
			const text = await kaya.getByTestId('decomposition').innerText();
			expect(!/NaN|–(?!\d)|Infinity/.test(text), `${code}: ${text}`);
			const [first, second] = [Number(await kaya.getByTestId('first').inputValue()), Number(await kaya.getByTestId('second').inputValue())];
			const impossible = rows.some((r) => r[0] === code && r[1] >= first && r[1] <= second && r[3] && r[4] && (Number(r[5]) * 1e6) / Number(r[4]) > coal);
			expect((await kaya.getByTestId('suspect').count()) === (impossible ? 1 : 0), `${code} ${first}–${second}: the note on CO2 per energy is ${impossible ? 'missing' : 'shown without cause'}`);
			flagged += impossible ? 1 : 0;
		}
		for (const code of ['EST', 'GNQ', 'KWT', 'MNG']) {
			await kaya.getByTestId('country').selectOption(code);
			expect((await kaya.getByTestId('suspect').count()) === 1, `${code} is not flagged`);
		}
		const [fuel] = table('emissions-history/coal.csv').find((r) => Number(r[2]) === coal);
		const warning = (await kaya.getByTestId('suspect').textContent()).replace(/\s+/g, ' ');
		expect(fuel === 'coke' && warning.includes(`above ${coal} g per MJ`) && warning.includes(`figure for ${fuel}`) && /EIA/.test(warning), warning);
		const source = JSON.parse(pack('emissions-history/manifest.json')).files.find((f) => f.path === 'coal.csv').source.url;
		expect((await kaya.getByTestId('suspect').getByRole('link').getAttribute('href')) === source, 'the warning does not link to the source in the manifest');
		expect(!/cannot do that|any coal/.test(await kaya.locator('main').textContent()), 'the page still says that burning fuel cannot do it');
		return `${codes.length} countries, ${flagged} flagged`;
	});

	await check('budget-next-year', 'a pack with one more year of emissions needs no change to either page', async () => {
		const context = await newContext();
		const longer = pack('emissions-history/global.csv').trimEnd() + '\n2027,38,5,estimate\n';
		const manifest = JSON.parse(pack('emissions-history/manifest.json'));
		Object.assign(manifest.files.find((f) => f.path === 'global.csv'), { bytes: longer.length, sha256: createHash('sha256').update(longer).digest('hex') });
		await context.route('**/model-packs/emissions-history/global.csv', (route) => route.fulfill({ contentType: 'text/csv', body: longer }));
		await context.route('**/model-packs/emissions-history/manifest.json', (route) => route.fulfill({ json: manifest }));
		const next = await open('carbon-budget', { context });
		await next.getByTestId('remaining').waitFor({ timeout: 30_000 });
		const left = 500 - between(2020, 2026) - 43;
		equal(await shown(next, 'remaining'), left, 0, 'left from 2028');
		equal(await shown(next, 'updated'), 130 - total(2026) - 43, 0, 'the update, from 2028');
		expect((await next.getByTestId('cuts-from').inputValue()) === '2028', `cuts start in ${await next.getByTestId('cuts-from').inputValue()}`);
		await next.locator('[data-testid=fair-status][data-status=ready]').waitFor({ timeout: 90_000 });
		const nextKaya = await open('kaya', { context });
		await nextKaya.getByTestId('share').waitFor({ timeout: 30_000 });
		return `${await shown(next, 'remaining')} GtCO2 from the start of 2028`;
	});

	await check('budget-tampered', 'a budget file that does not match its checksum is refused, with a message and no numbers', async () => {
		const context = await newContext();
		await context.route('**/model-packs/ar6-budgets/budgets.json', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace('500', '900') });
		});
		const bad = await open('carbon-budget', { context });
		const alert = bad.getByRole('alert').first();
		await alert.waitFor({ timeout: 30_000 });
		expect(/budgets\.json.*does not match the checksum/.test(await alert.textContent()), await alert.textContent());
		expect((await bad.getByTestId('remaining').count()) === 0, 'numbers are shown anyway');
	});
};
