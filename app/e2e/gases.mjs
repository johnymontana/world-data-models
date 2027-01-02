// The gas section of /kaya, against packs/emissions-by-gas read here with a separate reader.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export default async ({ appDir, check, expect, newContext, open }) => {
	const read = (path) => readFileSync(join(appDir, '..', 'packs', path), 'utf8');
	const csv = (path) => {
		const [head, ...lines] = read(path).trim().split('\n').map((l) => l.split(','));
		return lines.map((cells) => Object.fromEntries(head.map((c, i) => [c, cells[i]])));
	};
	const all = csv('emissions-by-gas/emissions.csv');
	const context = JSON.parse(read('emissions-by-gas/context.json'));
	const budget = csv('emissions-history/countries.csv');
	const latest = all.filter((r) => r.year === '2025' && !['WLD', 'EU27'].includes(r.code));
	const gwp = context.metric.gwp100;
	const parts = (r) => ({ co2: +r.co2_kt / 1000, ch4: (+r.ch4_kt * gwp.CH4) / 1000, n2o: (+r.n2o_kt * gwp.N2O) / 1000, fgases: +r.fgases_kt_co2e / 1000 });
	const sum = (r) => Object.values(parts(r)).reduce((a, b) => a + b, 0);
	const share = (r) => 1 - parts(r).co2 / sum(r);
	const place = (own, value) => 1 + latest.filter((r) => value(r) > value(own)).length;

	/** The dataset's own range, as printed. */
	const range = (gas) => `±${[...new Set(context.uncertainty.dataset[gas])].join('–')} %`;

	const number = (text) => Number(text.replace(/[+,\s%±]/g, '').replace('−', '-'));
	const page = await open('kaya');
	const requested = [];
	page.on('request', (r) => r.url().includes('emissions-by-gas') && requested.push(r.url()));
	const shown = async (id) => number(await page.getByTestId(id).textContent());
	const summary = page.getByText(/^Show emissions by gas for/);
	/** As printed: the page's own number of decimals, so that a value is compared to its last digit. */
	const same = (text, want, what) => {
		if (/^<0\.0*5$/.test(text)) {
			expect(want > 0 && want < Number(text.slice(1)), `${what}: page ${text}, expected ${want}`);
			return;
		}
		expect(!(want > 0 && number(text) === 0), `${what}: printed zero for ${want}`);
		const decimals = (text.split('.')[1] ?? '').replace(/\D/g, '').length;
		expect(Math.abs(number(text) - want) <= 0.5001 * 10 ** -decimals, `${what}: page ${text}, expected ${want}`);
	};

	await check('gases-lazy', 'the pack is fetched only when the section is opened, which the keyboard does', async () => {
		await summary.waitFor();
		await page.getByTestId('share').waitFor();
		// Everything the page loads by itself has been asked for by now.
		await page.waitForLoadState('networkidle');
		const before = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
		expect(before.some((u) => u.includes('emissions-history')), 'the page’s own pack is not among the requests, so this check sees nothing');
		expect(!before.some((u) => u.includes('emissions-by-gas')) && requested.length === 0, 'fetched before the section was opened');
		await summary.focus();
		await page.keyboard.press('Enter');
		await page.getByTestId('gas-table').waitFor();
		expect(requested.length === 3, `${requested.length} requests: ${requested.join()}`);
		await summary.press('Enter');
		await summary.press('Enter');
		await page.getByTestId('gas-table').waitFor();
		expect(requested.length === 3, 'fetched again when reopened');
	});

	await check('gases-numbers', 'total, share, places and every gas equal the pack, including the smallest fluorinated amounts', async () => {
		const shares = [];
		for (const code of ['USA', 'IND', 'NZL', 'ETH', 'DZA', 'TKM', 'VNM', 'BWA', 'MRT', 'GIN', 'MAR']) {
			await page.getByTestId('country').selectOption(code);
			const own = latest.find((r) => r.code === code);
			same(await page.getByTestId('other-share').textContent(), 100 * share(own), `${code} share`);
			same(await page.getByTestId('gas-total').textContent(), own.total_kt_co2e / 1000, `${code} total`);
			expect((await shown('place-share')) === place(own, share), `${code}: place by share ${await shown('place-share')}, expected ${place(own, share)}`);
			expect((await shown('place-total')) === place(own, (r) => +r.total_kt_co2e), `${code}: place by total`);
			for (const [gas, value] of Object.entries(parts(own))) {
				const cells = await page.locator(`[data-testid=gas-table] tr[data-gas=${gas}] td`).allTextContents();
				if (gas === 'fgases' && own.fgases_kt_co2e === '') {
					expect(cells[1] === '–' && cells[2] === '–', `${code}: a missing series is shown as ${cells}`);
					continue;
				}
				same(cells[1], value, `${code} ${gas}`);
				same(cells[2].replace(' %', ''), (100 * value) / sum(own), `${code} ${gas} share`);
				if (gas !== 'fgases') same(cells[0], +own[`${gas}_kt`], `${code} ${gas} mass`);
				expect(cells[3] === range(gas), `${code} ${gas} uncertainty: page ${cells[3]}, expected ${range(gas)}`);
			}
			const ofAll = await page.locator('[data-testid=gas-table] tr[data-gas=total] td').last().textContent();
			expect(ofAll === range('total'), `${code} total uncertainty: page ${ofAll}, expected ${range('total')}`);
			shares.push(`${code} ${(100 * share(own)).toFixed(0)} %`);
		}
		expect(share(latest.find((r) => r.code === 'NZL')) > 0.5 && share(latest.find((r) => r.code === 'ETH')) > 0.5, 'no country here has less than half CO2');
		return `not CO2: ${shares.join(', ')}`;
	});

	await check('gases-co2-difference', 'the CO2 of both sources and their difference are shown, for a country and for the world, and neither is rescaled', async () => {
		for (const [code, reason] of [['IND', /Annex I/], ['WLD', /flights and ships between countries/]]) {
			await page.getByTestId('country').selectOption(code);
			const here = all.find((r) => r.code === code && r.year === '2025').co2_kt / 1000;
			const other = +budget.find((r) => r.code === code && r.year === '2025').co2_mt;
			same(await page.getByTestId('co2-here').textContent(), here, `${code} here`);
			same(await page.getByTestId('co2-budget').textContent(), other, `${code} Global Carbon Budget`);
			same(await page.getByTestId('co2-gap').textContent(), here - other, `${code} difference`);
			expect(reason.test(await page.getByTestId('gases').textContent()), `${code}: no reason given`);
		}
		expect((await page.getByTestId('place-share').count()) === 0, 'the world has a place among countries');
	});

	await check('gases-chart', 'the chart has a description and a table with the pack’s numbers, and starts when asked', async () => {
		await page.getByTestId('country').selectOption('NZL');
		const chart = page.getByTestId('gases').locator('figure');
		const label = await chart.getByRole('img').getAttribute('aria-label');
		expect(/1980 to 2025/.test(label) && /Methane/.test(label), label);
		await page.getByTestId('gas-start').selectOption('1850');
		const table = chart.getByText('Data table', { exact: true });
		await table.focus();
		await page.keyboard.press('Enter');
		const row = chart.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '1900', exact: true }) });
		await row.waitFor();
		const cells = await row.getByRole('cell').allTextContents();
		const want = Object.values(parts(all.find((r) => r.code === 'NZL' && r.year === '1900')));
		want.forEach((value, i) => same(cells[i], value, `1900, column ${i}`));
		expect((await chart.locator('tbody tr').count()) === 176, `${await chart.locator('tbody tr').count()} years`);
	});

	await check('gases-small-co2', 'the US chart distinguishes zero in 1750 from a small positive amount in 1800', async () => {
		await page.getByTestId('country').selectOption('USA');
		await page.getByTestId('gas-start').selectOption('1750');
		const chart = page.getByTestId('gases').locator('figure');
		for (const year of ['1750', '1800']) {
			const row = chart.getByRole('row').filter({ has: page.getByRole('rowheader', { name: year, exact: true }) });
			const cell = await row.getByRole('cell').first().innerText();
			const want = parts(all.find((r) => r.code === 'USA' && r.year === year)).co2;
			expect(year === '1750' ? want === 0 && cell === '0' : want > 0 && cell === '<0.5', `${year}: ${cell} for ${want}`);
			same(cell, want, `US CO₂ in ${year}`);
		}
		await page.getByTestId('country').selectOption('NZL');
	});

	await check('gases-licence', 'the section and the CSV, fetched with the keyboard, say non-commercial and share-alike', async () => {
		const label = 'CC BY-NC-SA 4.0 · non-commercial use only, share-alike';
		expect((await page.getByTestId('gases').getByText(label).count()) === 2, 'the label is not beside the numbers and beside the download');
		const button = page.getByTestId('gases').getByRole('button', { name: /Download CSV/ });
		await button.focus();
		const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
		const lines = readFileSync(await download.path(), 'utf8').trim().split('\n');
		expect(download.suggestedFilename() === 'emissions-by-gas-NZL.csv' && lines.length === 277, `${download.suggestedFilename()}, ${lines.length} lines`);
		expect(lines.slice(1).every((l) => l.includes(label) && l.includes('10.5281/zenodo.22876287')), 'a row has no licence or citation');
		const source = JSON.parse(read('emissions-by-gas/manifest.json')).files.find((f) => f.path === 'emissions.csv');
		expect(source.attribution.includes(source.source.doi) && lines.slice(1).every((l) => l.endsWith(`"${source.attribution.replaceAll('"', '""')}"`)), 'a row lacks the full source attribution');
		const raw = read('emissions-by-gas/emissions.csv').split('\n').filter((l) => l.startsWith('NZL,'));
		expect(raw.every((l, i) => lines[i + 1].startsWith(`${l},`)), 'the rows are not those of the pack');
	});

	await check('gases-text', 'the section says what is left out, what CO2 equivalent hides and how uncertain methane and nitrous oxide are, with a source', async () => {
		const text = (await page.getByTestId('gases').textContent()).replace(/\s+/g, ' ');
		for (const wanted of [/Left out: land use/, /flights and ships/, /the ozone-depleting gases that the Montreal Protocol controls, such as CFCs and HCFCs/, /Fluorinated gases are HFCs/, `${range('ch4')} for methane and ${range('n2o')} for nitrous oxide, against ${range('co2')} for CO₂`, `Over 20 years, methane counts ${context.metric.gwp20.CH4}`, `±${context.uncertainty.world.ch4} % for methane, ±${context.uncertainty.world.n2o} % for nitrous oxide`, /Much of 2025 is estimated/])
			expect(typeof wanted === 'string' ? text.includes(wanted) : wanted.test(text), `missing: ${wanted}`);
		const { sources } = JSON.parse(read('emissions-by-gas/manifest.json')).files.find((f) => f.path === 'context.json');
		const uncertain = page.getByTestId('gases').getByRole('listitem').filter({ hasText: 'much less certain than CO₂' });
		expect(text.includes('The review gives no confidence level for methane in individual countries.'), 'missing national methane confidence caveat');
		const { oecd, other } = context.uncertainty.national.n2o;
		expect(text.includes(`For nitrous oxide, the 95 % confidence intervals are ±${oecd} % in those OECD countries and up to ±${other} % elsewhere`), 'missing national nitrous oxide intervals');
		for (const part of ['dataset', 'world', 'national']) {
			const { doi } = sources[context.uncertainty[part].source];
			expect((await uncertain.locator(`a[href="https://doi.org/${doi}"]`).count()) === 1, `the uncertainty (${part}) has no source`);
		}
	});

	await check('gases-every-country', 'every country can be chosen with the section open, and one the dataset lacks is said to be missing', async () => {
		const codes = await page.getByTestId('country').locator('option').evaluateAll((options) => options.map((o) => o.value));
		const none = [];
		for (const code of codes) {
			await page.getByTestId('country').selectOption(code);
			if (await page.getByTestId('gases-none').count()) none.push(code);
			else expect(!/NaN|Infinity|undefined/.test(await page.getByTestId('gases').innerText()), `${code} shows a broken number`);
		}
		expect(none.join() === 'PSE', `without figures: ${none.join()}`);
		return `${codes.length} countries`;
	});

	await check('gases-tampered', 'a table that does not match its checksum is refused, and the rest of the page keeps working', async () => {
		const context = await newContext();
		await context.route('**/model-packs/emissions-by-gas/emissions.csv', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace('NZL,2025,30200', 'NZL,2025,10200') });
		});
		const bad = await open('kaya', { context });
		await bad.getByText(/^Show emissions by gas for/).click();
		const alert = bad.getByTestId('gases').getByRole('alert');
		await alert.waitFor({ timeout: 30_000 });
		expect(/emissions\.csv.*does not match the checksum/.test(await alert.textContent()), await alert.textContent());
		expect((await bad.getByTestId('gas-table').count()) === 0 && (await bad.getByTestId('share').count()) === 1, 'numbers are shown anyway, or the page is gone');
	});
};
