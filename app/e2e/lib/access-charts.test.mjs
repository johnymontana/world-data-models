// Synthetic negative controls for the audit. Real chart inputs are checked
// separately on every page reached through the site's navigation.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { checkCharts } from './access-charts.mjs';
import { loadPlaywright } from './harness.mjs';

let browser;
before(async () => { browser = await loadPlaywright().chromium.launch(); });
after(async () => browser?.close());

async function fixture(t) {
	const page = await browser.newPage();
	t.after(() => page.close());
	await page.setContent(`<main>
		<figure>
			<figcaption>Test chart</figcaption>
			<svg role="img" aria-label="Test chart. A synthetic series."></svg>
			<p class="visually-hidden">A synthetic series.</p>
			<details data-source-cell='{"row":3,"column":"Test","value":-2.478}'>
				<summary>Data table</summary>
				<table>
					<thead><tr><th scope="col">Step</th><th scope="col">Test</th></tr></thead>
					<tbody>
						<tr><th scope="row">2</th><td>–</td></tr>
						<tr><th scope="row">3</th><td>−2.48</td></tr>
					</tbody>
				</table>
			</details>
		</figure>
	</main>`);
	return page;
}

test('finds a finite sample after a gap, checks the rounding and restores the disclosure', async (t) => {
	const page = await fixture(t);
	assert.equal(await checkCharts(page), 1);
	assert.equal(await page.locator('details[open]').count(), 0);
});

test('detects a chart that never comes, and a drawing with neither role nor figure', async (t) => {
	const page = await fixture(t);
	page.setDefaultTimeout(500);
	await assert.rejects(checkCharts(page, 2, 500), /Timeout 500ms/);
	await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<svg width="20" height="20"></svg>'));
	await assert.rejects(checkCharts(page), /missing its figure/);
	await page.evaluate(() => document.querySelector('main > svg').setAttribute('aria-hidden', 'true'));
	assert.equal(await checkCharts(page), 1);
});

for (const [name, fault, error] of [
	['a missing table', () => document.querySelector('table').remove(), /missing accessible data table/],
	['a wrong value', () => document.querySelector('tbody tr:last-child td').textContent = '−2.47', /table -2.47, input -2.478/],
	['a missing cell', () => document.querySelector('tbody tr:last-child td').remove(), /table undefined/],
	['a missing caption', () => document.querySelector('figcaption').remove(), /Missing chart title or description/],
	['a missing description', () => document.querySelector('p').remove(), /Missing chart title or description/],
	['a wrong row label', () => document.querySelector('tbody tr:last-child th').textContent = '4', /missing or ambiguous headers/]
]) {
	test(`detects ${name}`, async (t) => {
		const page = await fixture(t);
		await page.evaluate(fault);
		await assert.rejects(checkCharts(page), error);
		assert.equal(await page.locator('details[open]').count(), 0);
	});
}

test('the CO₂ pathway and its table both follow the model, even when the two agree with each other', async (t) => {
	const page = await browser.newPage();
	t.after(() => page.close());
	await page.setContent(`<main>
		<fieldset>
			<input type="radio" name="sector" value="landUse" checked>
			<svg data-testid="drag" aria-label="Test pathway"><g role="slider" data-decade="2050" aria-valuenow="2.37"/></svg>
			<p class="hint">Adjust with arrow keys.</p>
			<details>
				<summary>Edit as a table</summary>
				<table data-testid="decades">
					<caption>Emissions by decade</caption>
					<tbody><tr><th scope="row">2050</th><td><input data-testid="landUse-2050" type="number" value="2.37"></td></tr></tbody>
				</table>
			</details>
		</fieldset>
	</main>`);
	await page.evaluate(() => {
		globalThis.__wdm = {
			session: { current: { get: () => ({ run: { inputs: { scenario: 'test', edits: [] } } }) } },
			fair: { emissions: async () => ({ years: [2050], series: { 'CO2 AFOLU': [2.371] } }) }
		};
	});
	assert.equal(await checkCharts(page), 1);
	await page.evaluate(() => {
		document.querySelector('input[type=number]').value = '2.36';
		document.querySelector('[role=slider]').setAttribute('aria-valuenow', '2.36');
	});
	await assert.rejects(checkCharts(page), /differs from the emissions/);
	assert.equal(await page.locator('details[open]').count(), 0);
});
