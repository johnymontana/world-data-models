// The stock-turnover page, against the same equations worked out here in another
// way, and its FaIR difference against a direct run of the module in Node.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

export default async ({ appDir, check, expect, newContext, open }) => {
	const pack = (path) => readFileSync(join(appDir, '..', 'packs', path), 'utf8');
	const { cases, starting_choices: start } = JSON.parse(pack('stock-turnover/cases.json'));
	const manifest = JSON.parse(pack('stock-turnover/manifest.json'));
	const caseOf = (id) => {
		const c = cases.find((x) => x.id === id);
		return { mean: c.mean_lifetime.value, sd: c.spread.value, stock: c.stock.value, intensity: c.intensity.value };
	};

	// ---- the model again, straight from the equations ----
	/** Mean and variance of a Weibull curve of scale 1 by summing under it: no gamma function. */
	function moments(shape) {
		const [n, top] = [200_000, 40 ** (1 / shape)];
		let [mean, second] = [0, 0];
		for (let i = 0; i < n; i += 1) {
			const x = ((i + 0.5) * top) / n;
			const s = Math.exp(-(x ** shape));
			mean += (s * top) / n;
			second += (2 * x * s * top) / n;
		}
		return { mean, cv: Math.sqrt(second / mean ** 2 - 1) };
	}
	function survival(mean, sd) {
		if (sd === 0) return (a) => (a < mean ? 1 : 0);
		let [low, high] = [0.9, 60];
		for (let i = 0; i < 50; i += 1) {
			const k = Math.sqrt(low * high);
			if (moments(k).cv > sd / mean) low = k;
			else high = k;
		}
		const scale = mean / moments(low).mean;
		return (a) => Math.exp(-((a / scale) ** low));
	}
	/** The last year of sale in each colour of the first chart; the first also holds everything older. */
	const GROUP_ENDS = [2006, 2016, 2026, 2036, 2046, 2056, 2100];
	const GROUP_LABELS = ['Sold up to 2006', 'Sold 2007–2016', 'Sold 2017–2026', 'Sold 2027–2036', 'Sold 2037–2046', 'Sold 2047–2056', 'Sold 2057–2100'];
	function model({ mean, sd, stock, intensity, growth = 0, share = () => 0, retireAt = Infinity }) {
		const phi = survival(mean, sd);
		const BACK = 400;
		let life = 0;
		for (let a = 0; a < BACK; a += 1) life += phi(a);
		const sold = new Map();
		for (let y = 2026 - BACK + 1; y <= 2026; y += 1) sold.set(y, [stock / life, 0]);
		const inUse = (t, v) => {
			const [n, clean] = sold.get(v);
			const left = n * phi(t - v);
			return [t > 2026 && t - v >= retireAt ? 0 : left * (1 - clean), left * clean];
		};
		const rows = [];
		for (let t = 2026; t <= 2100; t += 1) {
			let [fossil, clean, today] = [0, 0, 0];
			const groups = GROUP_ENDS.map(() => 0);
			const group = (v) => GROUP_ENDS.findIndex((end) => v <= end);
			for (const v of sold.keys()) {
				if (v === t && t > 2026) continue;
				const [f, c] = inUse(t, v);
				fossil += f;
				clean += c;
				groups[group(v)] += f + c;
				if (v <= 2026) today += f;
			}
			const wanted = stock * (1 + growth / 100) ** (t - 2026);
			const surplus = t > 2026 && fossil + clean > wanted * (1 + 1e-9);
			if (t > 2026) {
				const n = Math.max(0, wanted - fossil - clean);
				sold.set(t, [n, share(t)]);
				fossil += n * (1 - share(t));
				clean += n * share(t);
				groups[group(t)] += n;
			}
			rows.push({ t, groups, fossil, clean, surplus, share: t > 2026 ? share(t) : 0, e: (fossil * intensity) / 1000, today: (today * intensity) / 1000 });
		}
		let committed = 0;
		for (let j = 1; j < BACK; j += 1) for (let a = j; a < BACK + j; a += 1) committed += ((stock / life) * phi(a) * intensity) / 1000;
		return { rows, committed };
	}
	const sCurve = (by) => (y) => {
		const x = Math.min(1, (y - 2026) / (by - 2026));
		return 3 * x ** 2 - 2 * x ** 3;
	};
	const linear = (by) => (y) => Math.min(1, (y - 2026) / (by - 2026));

	// ---- reading the page ----
	const number = (text) => Number(text.replace(/[+,\s]/g, '').replace('−', '-'));
	const near = (got, want, digits, what) => expect(Math.abs(got - want) <= 0.5001 * 10 ** -digits, `${what}: page ${got}, expected ${want}`);
	// By way of the Stores page, which leaves the coordinator of this document at hand for reading the registry.
	const page = await open('stores');
	await page.waitForFunction(() => globalThis.__wdm?.constellation);
	await page.getByRole('link', { name: 'Stock turnover', exact: true }).first().click();
	await page.getByTestId('committed').waitFor();
	const shown = async (id) => number(await page.getByTestId(id).textContent());
	const slide = (id, value) =>
		page.getByTestId(id).evaluate((el, v) => {
			el.value = String(v);
			el.dispatchEvent(new Event('input', { bubbles: true }));
		}, value);
	/** The data table of the nth chart: one array of numbers per year. */
	async function table(n) {
		const figure = page.getByRole('figure').nth(n);
		if ((await figure.getByRole('table').count()) === 0) await figure.locator('summary').click();
		await figure.getByRole('table').waitFor();
		const rows = await figure.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
		return rows.map((r) => r.map(number));
	}
	async function compareTables({ rows, committed }, plain) {
		near(await shown('committed'), committed, 1, 'committed');
		const [vintages, shares, yearly, total] = [await table(0), await table(1), await table(2), await table(3)];
		for (const t of [vintages, shares, yearly, total]) expect(t.length === 75, `${t.length} rows`);
		const heads = await page.getByRole('figure').nth(0).locator('thead th').allTextContents();
		GROUP_LABELS.forEach((label, g) => expect(heads[g + 1]?.includes(label), `column ${g + 1} is "${heads[g + 1]}", not "${label}"`));
		let [today, later] = [0, 0];
		rows.forEach((r, i) => {
			const all = r.fossil + r.clean;
			expect(vintages[i][0] === r.t, `row ${i} is ${vintages[i][0]}`);
			expect(vintages[i].length === 1 + GROUP_ENDS.length, `${vintages[i].length - 1} groups in ${r.t}`);
			r.groups.forEach((n, g) => near(vintages[i][g + 1], n, 0, `${r.t} in use, ${GROUP_LABELS[g]}`));
			near(shares[i][1], 100 * r.share, 1, `${r.t} share of sales`);
			near(shares[i][2], (100 * r.clean) / all, 1, `${r.t} share of stock`);
			near(yearly[i][1], r.e, 2, `${r.t} emissions`);
			near(yearly[i][2], plain.rows[i].e, 2, `${r.t} emissions without`);
			if (i > 0) {
				today += r.today;
				later += r.e - r.today;
			}
			near(total[i][1], today, 1, `${r.t} from today's stock`);
			near(total[i][2], later, 1, `${r.t} from later units`);
		});
		const avoided = plain.rows.slice(1).reduce((a, r) => a + r.e, 0) - rows.slice(1).reduce((a, r) => a + r.e, 0);
		near(await shown('avoided'), avoided, 1, 'avoided');
		const half = rows.findIndex((r) => r.fossil / (r.fossil + r.clean) <= 0.5);
		near(await shown('half'), rows[half].t, 0, 'half of the stock');
		return `committed ${committed.toFixed(1)} Gt, avoided ${avoided.toFixed(1)} Gt, half in ${rows[half].t}`;
	}

	await check('turnover-defaults', 'every default is the pack’s, with its source and licence beside it', async () => {
		const sources = manifest.files.find((f) => f.path === 'cases.json').sources;
		for (const c of cases) {
			await page.getByLabel(c.label, { exact: true }).check();
			for (const [key, id, control] of [
				['mean_lifetime', 'meanLifetime', 'mean-lifetime'],
				['spread', 'spread', 'spread'],
				['stock', 'stock', 'stock'],
				['intensity', 'intensity', 'intensity']
			]) {
				const value = Number(await page.getByTestId(control).inputValue());
				expect(value === c[key].value, `${c.id} ${key}: ${value}, pack ${c[key].value}`);
				const row = page.locator(`[data-quantity=${id}]`);
				const text = await row.innerText();
				expect(text.includes(String(c[key].value)) && text.includes('the default'), text);
				expect(text.includes(sources[c[key].source].title) && /CC BY 4\.0/.test(text), `no source or licence: ${text}`);
			}
		}
		for (const [control, want] of [
			['clean-by', start.clean_by],
			['shape', start.shape],
			['growth', start.growth],
			['retire-at', start.retire_at]
		])
			expect((await page.getByTestId(control).inputValue()) === String(want), `${control} does not start at ${want}`);
		await page.getByTestId('stock').fill('1000');
		expect(/your number/.test(await page.locator('[data-quantity=stock]').innerText()), 'a typed number is still called the default');
	});

	const cars = { ...caseOf('cars') };
	const coal = { ...caseOf('coal') };
	await check('turnover-cars', 'the tables of all four charts and the committed emissions equal a separate calculation, for the defaults', async () => {
		await page.getByLabel('Coal power plants', { exact: true }).check();
		await page.getByLabel('Cars', { exact: true }).check();
		return compareTables(model({ ...cars, share: sCurve(start.clean_by) }), model(cars));
	});

	// Coal, with everything moved: also the settings of the FaIR comparison.
	const moved = { ...coal, mean: 40, sd: 12, stock: 2100, intensity: 4.5, growth: -0.5 };
	await check('turnover-edited', 'the same for coal plants with every control moved and early retirement', async () => {
		await page.getByLabel('Coal power plants', { exact: true }).check();
		await slide('mean-lifetime', moved.mean);
		await slide('spread', moved.sd);
		await page.getByTestId('stock').fill(String(moved.stock));
		await page.getByTestId('intensity').fill(String(moved.intensity));
		await slide('growth', moved.growth);
		await slide('clean-by', 2040);
		await page.getByTestId('shape').selectOption('linear');
		await page.getByTestId('retires-early').check();
		await slide('retire-at', 25);
		const text = await compareTables(model({ ...moved, share: linear(2040), retireAt: 25 }), model(moved));
		expect((await page.getByTestId('surplus').count()) === 0, 'surplus is marked without cause');
		return text;
	});

	// ---- FaIR, run here ----
	const scenarioPack = (name) => pack(`scenarios/${name}`);
	const fair = await instantiate(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm')));
	const ensemble = fair.createEnsemble(scenarioPack('species_configs_properties.csv'), scenarioPack('calibrated_constrained_parameters.csv'));
	/** Each member's mean warming over 2081–2100, with `less(year)` Gt taken from fossil CO2. */
	function warming(scenario, less) {
		const rows = scenarioPack(`emissions_${scenario}.csv`).trim().split('\n');
		const column = rows[0].split(',').indexOf('CO2 FFI');
		const edited = rows.map((line, i) => {
			if (i === 0) return line;
			const cells = line.split(',');
			cells[column] = String(Number(cells[column]) - less(Math.floor(Number(cells[0]))));
			return cells.join(',');
		});
		const input = ensemble.createScenario({ emissions: [scenarioPack('emissions_historical.csv'), edited.join('\n')], forcing: scenarioPack('forcing_solar_volcanic.csv') });
		const out = ensemble.run(input);
		input.free();
		const at = (m, y) => out.temperature[(m * out.timebounds + y - 1750) * out.layers];
		const mean = (m, from, to) => {
			let t = 0;
			for (let y = from; y <= to; y += 1) t += (at(m, y) + at(m, y + 1)) / 2;
			return t / (to - from + 1);
		};
		return Array.from({ length: out.members }, (_, m) => mean(m, 2081, 2100) - mean(m, 1850, 1900));
	}
	const percentile = (values, p) => {
		const sorted = [...values].sort((a, b) => a - b);
		const h = ((sorted.length - 1) * p) / 100;
		const low = Math.floor(h);
		return sorted[low] + (h - low) * (sorted[Math.ceil(h)] - sorted[low]);
	};
	const ready = (tab = page) => tab.locator('[data-testid=fair-status][data-status=ready]').waitFor({ timeout: 90_000 });
	const isRecorded = (tab = page) => tab.getByTestId('fair-status').filter({ hasText: 'Recorded in this browser’s run registry.' }).waitFor({ timeout: 90_000 });
	const inStore = async (tab = page) => {
		return tab.evaluate(async () => {
			const { rows } = await globalThis.__wdm.constellation.query(
				'workspace',
				'MATCH (r:Run)-[:PRODUCED]->(v:RunResult) WHERE v.name = $name RETURN r.key AS id, r.inputs AS inputs, v.value AS value ORDER BY r.recorded_at',
				{ name: 'warming difference from the scenario 2081-2100 p50' }
			);
			return rows.map((r) => ({ id: r.id, inputs: JSON.parse(r.inputs), value: r.value }));
		});
	};
	let median;

	await check('turnover-fair', 'the change in warming equals a direct run of the module with the separate calculation’s emissions', async () => {
		await page.getByTestId('scenario').selectOption('ssp370');
		await page.getByTestId('compare').click();
		await ready();
		const [changed, plain] = [model({ ...moved, share: linear(2040), retireAt: 25 }), model(moved)];
		const less = (y) => (y > 2026 && y <= 2100 ? plain.rows[y - 2026].e - changed.rows[y - 2026].e : 0);
		const without = warming('ssp370', () => 0);
		const difference = warming('ssp370', less).map((v, m) => v - without[m]);
		median = percentile(difference, 50);
		near(await shown('warming-p50'), median, 3, 'median');
		const range = (await page.getByTestId('warming-range').textContent()).split(' to ').map(number);
		near(range[0], percentile(difference, 5), 3, 'p5');
		near(range[1], percentile(difference, 95), 3, 'p95');
		expect(median < -0.01, `the difference is only ${median}`);
		return `SSP3-7.0: ${median.toFixed(3)} °C [${range}]`;
	});

	await check('turnover-recorded', 'the comparison is in the run registry with its settings and its difference', async () => {
		await isRecorded();
		const runs = await inStore();
		expect(runs.length === 1, `${runs.length} comparisons are stored`);
		const [{ inputs, value }] = runs;
		expect(Math.abs(value - median) < 1e-6, `stored ${value}, direct run ${median}`);
		const { equipment, change } = inputs.turnover;
		expect(equipment.meanLifetime === 40 && equipment.growth === -0.5 && change.clean.by === 2040 && change.retireAt === 25, JSON.stringify(inputs.turnover));
		const panel = page.getByTestId('lineage-fair');
		await panel.locator('summary').first().click();
		await panel.locator('[data-testid=trace][data-state=ready]').waitFor({ timeout: 30_000 });
		const packs = await panel.getByTestId('pack-name').allTextContents();
		expect([...packs].sort().join() === 'scenarios,stock-turnover', `the panel names the packs ${packs}`);
		expect((await panel.textContent()).includes('10.1186/s12544-020-00464-0'), 'the panel does not lead to the source of the lifetimes');
	});

	await check('turnover-stale', 'a changed control marks the comparison as out of date, and is not recorded by itself', async () => {
		await slide('clean-by', 2050);
		await page.getByText('The settings have changed since this comparison.').waitFor();
		expect((await inStore()).length === 1, 'a slider step was recorded');
	});

	const zeroHeadline = async (tab, changeSet) => {
		const text = (await tab.locator('p').filter({ has: tab.getByTestId('no-difference') }).innerText()).replace(/\s+/g, ' ');
		expect(text.includes('No difference.') && text.includes('every member gives exactly the same warming.'), text);
		expect(text.includes('Nothing was changed') === !changeSet, text);
		if (changeSet) expect(text.includes('leaves emissions the same'), text);
	};

	await check('turnover-no-change', 'with no change set, the difference in warming is exactly zero', async () => {
		await page.getByTestId('becomes-clean').uncheck();
		await page.getByTestId('retires-early').uncheck();
		await page.getByTestId('compare').click();
		await ready();
		await page.getByTestId('no-difference').waitFor();
		await zeroHeadline(page, false);
		await isRecorded();
		const values = (await inStore()).map((r) => r.value);
		expect(values.length === 2 && values[1] === 0, `stored ${values}`);
		await table(4);
		const cells = await page.getByRole('figure').nth(4).locator('tbody td').allTextContents();
		expect(cells.length > 100 && cells.every((c) => /^0\.000( to 0\.000)?$/.test(c.trim())), cells.find((c) => !/^0\.000/.test(c.trim())) ?? 'no cells');
	});

	await check('turnover-retirement-handover', 'retiring coal plants at 30 with fossil sales and no growth leaves emissions unchanged, and the waiting comparison is stored once when the other tab closes', async () => {
		const context = await newContext();
		const owner = await open('stores', { context });
		await owner.locator('[data-testid=stores] tr[data-store=workspace][data-status=ready]').waitFor({ timeout: 60_000 });
		const other = await open('stores', { context });
		await other.locator('[data-testid=stores] tr[data-store=workspace][data-status=owned-elsewhere]').waitFor({ timeout: 60_000 });
		await other.getByRole('link', { name: 'Stock turnover', exact: true }).first().click();
		await other.getByLabel('Coal power plants', { exact: true }).check();
		await other.getByTestId('becomes-clean').uncheck();
		await other.getByTestId('retires-early').check();
		await other.getByTestId('retire-at').fill('30');
		await other.getByTestId('growth').fill('0');
		await other.getByTestId('compare').click();
		await ready(other);
		await zeroHeadline(other, true);
		await other.getByTestId('fair-status').filter({ hasText: 'Will be recorded when the workspace store is free' }).waitFor({ timeout: 90_000 });
		const waiting = await other.getByTestId('lineage-fair').getByTestId('run-id').textContent();
		expect((await inStore(owner)).length === 0, 'the comparison was stored before handover');
		await owner.close();
		await isRecorded(other);
		const runs = await inStore(other);
		expect(runs.length === 1 && runs[0].id === waiting && runs[0].value === 0, JSON.stringify(runs.map(({ id, value }) => [id, value])));
		const { equipment, change } = runs[0].inputs.turnover;
		expect(equipment.growth === 0 && change.clean === null && change.retireAt === 30, JSON.stringify(runs[0].inputs.turnover));
		// Changing a control marks the comparison stale, but its explanation belongs to the old settings.
		await other.getByTestId('retires-early').uncheck();
		await other.locator('[data-testid=fair-status][data-status=stale]').waitFor();
		await zeroHeadline(other, true);
		await other.close();
	});

	await check('turnover-clean-zero', 'switching to clean sales at zero emissions per unit leaves emissions unchanged', async () => {
		const fresh = await open('stock-turnover', { context: await newContext() });
		await fresh.getByLabel('Coal power plants', { exact: true }).check();
		await fresh.getByTestId('becomes-clean').check();
		await fresh.getByTestId('intensity').fill('0');
		await fresh.getByTestId('compare').click();
		await ready(fresh);
		await zeroHeadline(fresh, true);
		await fresh.close();
	});

	await check('turnover-surplus', 'years in which more survives than is wanted are marked', async () => {
		await slide('growth', -6);
		const { rows } = model({ ...moved, growth: -6 });
		const marked = rows.filter((r) => r.surplus).map((r) => r.t);
		expect(marked.length > 0, 'the separate calculation has no surplus');
		const text = await page.getByTestId('surplus').textContent();
		const spans = [...text.matchAll(/(20\d\d|2100)(?:–(2\d\d\d))?/g)].flatMap(([, a, b]) => Array.from({ length: Number(b ?? a) - Number(a) + 1 }, (_, i) => Number(a) + i));
		expect(spans.join() === marked.join(), `marked ${spans}, expected ${marked}`);
		return text.trim().slice(0, 40);
	});

	await check('turnover-adds', 'retiring early with fossil sales and falling demand is called what it is, added or avoided emissions', async () => {
		await page.getByLabel('Cars', { exact: true }).check();
		await page.getByLabel('Coal power plants', { exact: true }).check();
		await page.getByTestId('retires-early').check();
		const total = (rows) => rows.slice(1).reduce((a, r) => a + r.e, 0);
		const said = [];
		for (const [growth, retireAt, word] of [
			[-3, 30, 'adds'],
			[-10, 1, 'avoids'],
			[0, 30, 'avoids']
		]) {
			await slide('growth', growth);
			await slide('retire-at', retireAt);
			const less = total(model({ ...coal, growth }).rows) - total(model({ ...coal, growth, retireAt }).rows);
			expect(growth === 0 ? Math.abs(less) < 1e-6 : word === 'adds' ? less < -1 : less > 1, `the separate calculation avoids ${less}`);
			near(await shown('avoided'), Math.abs(less), 1, `growth ${growth}, retiring at ${retireAt}`);
			const text = (await page.getByTestId('summary').textContent()).replace(/\s+/g, ' ');
			expect(text.includes(`the change ${word} ${Math.abs(less).toFixed(1)} GtCO₂`), text);
			said.push(`${word} ${Math.abs(less).toFixed(1)}`);
		}
		const main = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
		expect(/saves nothing, as long as no more units are in use than wanted/.test(main) && /Either effect can be the larger one/.test(main), 'the page does not say when early retirement matters');
		return said.join(', ');
	});

	await check('turnover-numbers', 'a missing or impossible number is refused with a message, and nothing is calculated', async () => {
		for (const bad of ['', '0', '-5', '1e9']) {
			await page.getByTestId('stock').fill(bad);
			expect(/Enter a number in use above 0/.test(await page.locator('#bad-numbers').textContent()), `"${bad}" has no message`);
			expect((await page.getByTestId('committed').count()) === 0, `"${bad}" is calculated`);
			expect((await page.getByTestId('stock').getAttribute('aria-invalid')) === 'true', `"${bad}" is not marked`);
		}
		await page.getByTestId('stock').fill('2100');
		await page.getByTestId('committed').waitFor();
	});

	await check('turnover-access', 'every control has a label and works by keyboard, and every chart has a description and a data table', async () => {
		const fresh = await open('stock-turnover');
		await fresh.getByTestId('committed').waitFor();
		const unnamed = await fresh.locator('main input, main select, main button').evaluateAll((els) => els.filter((el) => !(el.labels?.length || el.textContent.trim())).length);
		expect(unnamed === 0, `${unnamed} controls without a label`);
		for (const [name, key, want] of [
			[/Mean lifetime:/, 'ArrowRight', /Mean lifetime: 21\.9 years/],
			[/Spread \(standard deviation\)/, 'ArrowLeft', /Spread \(standard deviation\): 5\.2 years/],
			[/Growth of the number in use/, 'ArrowRight', /Growth of the number in use: 0\.1 %/],
			[/All sales are clean from/, 'ArrowRight', /All sales are clean from 2036/]
		]) {
			await fresh.getByLabel(name).focus();
			await fresh.keyboard.press(key);
			await fresh.getByLabel(want).waitFor();
		}
		await fresh.getByLabel('Retire fossil units early').focus();
		await fresh.keyboard.press('Space');
		await fresh.getByLabel(/at the age of 30 years/).focus();
		await fresh.keyboard.press('ArrowLeft');
		await fresh.getByLabel(/at the age of 29 years/).waitFor();
		await fresh.getByLabel('Path until then').focus();
		await fresh.keyboard.press('ArrowDown');
		expect((await fresh.getByTestId('shape').inputValue()) === 'linear', 'the path does not follow the arrow key');
		await fresh.getByTestId('compare').focus();
		await fresh.keyboard.press('Enter');
		await fresh.getByTestId('warming-p50').waitFor({ timeout: 90_000 });
		const charts = fresh.getByRole('img');
		expect((await charts.count()) === 5, `${await charts.count()} charts`);
		for (let i = 0; i < 5; i += 1) {
			expect((await charts.nth(i).getAttribute('aria-label')).length > 60, `chart ${i} has no description`);
			expect((await fresh.getByRole('figure').nth(i).locator('summary').count()) === 1, `chart ${i} has no table`);
		}
		const main = await fresh.locator('main').innerText();
		expect(!/NaN|undefined|Infinity/.test(main), 'a number is missing on the page');
		const left = await fresh.getByTestId('left-out').innerText();
		for (const part of ['Costs', 'Charging and fuel supply', 'Emissions from making things', 'Changes in use with age']) expect(left.includes(part), `"${part}" is not listed as left out`);
		await fresh.close();
	});

	await check('turnover-tampered', 'a pack file that does not match its checksum is refused, with a message and no numbers', async () => {
		const context = await newContext();
		await context.route('**/model-packs/stock-turnover/cases.json', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace('21.8', '12.8') });
		});
		const bad = await open('stock-turnover', { context });
		const alert = bad.getByRole('alert').first();
		await alert.waitFor({ timeout: 30_000 });
		expect(/cases\.json.*does not match the checksum/.test(await alert.textContent()), await alert.textContent());
		expect((await bad.getByTestId('committed').count()) === 0, 'numbers are shown anyway');
	});
};
