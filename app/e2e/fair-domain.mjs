// The editor limits CO2 removal. Give an edited SSP2-4.5 request a path
// beyond that limit at the worker boundary, leaving the real results intact.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

async function reference(appDir) {
	const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
	const wasm = readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm'));
	const ensemble = (await instantiate(wasm)).createEnsemble(pack('species_configs_properties.csv'), pack('calibrated_constrained_parameters.csv'));
	const input = ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack('emissions_ssp245.csv')], forcing: pack('forcing_solar_volcanic.csv') });
	const column = ensemble.speciesIndex('CO2 FFI');
	input.editEmissions((table) => {
		for (let year = 2030; year < 2300; year++) table[(year - input.startYear) * ensemble.species.length + column] = -40;
	});
	const { nonphysicalFrom } = ensemble.run(input);
	input.free();
	ensemble.free();
	return {
		members: nonphysicalFrom.length,
		count: nonphysicalFrom.filter(Number.isFinite).length,
		first: Math.min(...nonphysicalFrom),
		by2100: nonphysicalFrom.filter((year) => year <= 2100).length
	};
}

function installHook() {
	window.Worker = class extends Worker {
		constructor(url, options) {
			super(url, options);
			if (options?.name !== 'model:fair') return;
			this.postMessage = (message, ...rest) => {
				if (message.type === 'call' && message.op === 'run' && message.args.scenario === 'ssp245' && message.args.edits?.length) {
					const edits = [{ kind: 'replace', species: 'CO2 FFI', from: 2030, values: Array(2300 - 2030).fill(-40) }];
					message = { ...message, args: { ...message.args, edits } };
				}
				super.postMessage(message, ...rest);
			};
		}
	};

	// Count live-region insertions and text changes. A count of elements at
	// the end alone would miss an alert recreated on each change of year.
	window.fairAnnouncements = [];
	let previous, previousText;
	new MutationObserver(() => {
		const node = document.querySelector('[data-testid=fair-domain]');
		if (node && (node !== previous || node.textContent !== previousText)) window.fairAnnouncements.push(node.textContent);
		previous = node;
		previousText = node?.textContent;
	}).observe(document, { childList: true, characterData: true, subtree: true });
}

export default async ({ appDir, check, expect, newContext, open }) => {
	const result = await reference(appDir);
	expect(result.count === 175 && result.members === 841, JSON.stringify(result));
	const timeout = 60_000;
	const start = async (path) => {
		const context = await newContext();
		await context.addInitScript(installHook);
		return open(path, { context });
	};
	const verify = async (page, where, affected) => {
		const warning = page.getByTestId('fair-domain');
		const notices = await page.evaluate(() => window.fairAnnouncements.splice(0));
		const wanted = affected ? 1 : 0;
		expect(notices.length === wanted && (await warning.count()) === wanted, `${where}: expected ${wanted} warning(s), saw ${JSON.stringify(notices)}`);
		if (!affected) return;
		const count = `${result.count} of ${result.members}`;
		const live = page.getByRole('alert').or(page.getByRole('status')).filter({ hasText: count });
		expect((await live.count()) === 1 && (await warning.and(live).isVisible()), `${where}: expected one accessible warning with “${count}”`);
		const text = await warning.innerText();
		expect(text.includes(String(result.first)) && /no physical meaning/i.test(text) && /percentile bands.*include/i.test(text), `${where}: ${text}`);
	};

	for (const edited of [true, false]) {
		await check(`fair-domain-${edited ? 'edited' : 'base'}`, `the explorer, warming map and two-layer model ${edited ? 'warn once each' : 'show no warning'} for the same path`, async () => {
			const page = await start('fair');
			const visit = (name) => page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true }).click();
			const headline = (edited) => page.locator(`[data-testid=headline][data-scenario=ssp245][data-edited=${edited}]`).waitFor({ timeout });
			const recorded = page.locator('[data-testid=recorded][data-stored=true]');
			await headline(false);
			if (edited) {
				await verify(page, 'initial run', false);
				await page.getByTestId('shape').check();
				await headline(true);
			}
			await page.getByTestId('horizon').selectOption('2300');
			await recorded.waitFor({ timeout });
			const id = await recorded.getAttribute('data-run');
			await verify(page, 'fair', edited);

			await visit('Warming map');
			await page.getByTestId('mode-run').check();
			await page.getByTestId('percentile').selectOption('95');
			const basis = edited ? 'SSP2-4.5 (edited), 95th percentile' : 'SSP2-4.5, 95th percentile';
			await page.getByTestId('basis').filter({ hasText: basis }).waitFor({ timeout });
			await page.getByTestId('year').press('End');
			await page.getByTestId('year-value').filter({ hasText: '2100' }).waitFor();
			if (edited) {
				const detail = await page.getByTestId('affected-year').innerText();
				expect(detail.includes(`2100, ${result.by2100} of ${result.members}`), detail);
			}
			await verify(page, 'globe', edited);
			await page.getByTestId('mode-level').check();
			await page.getByTestId('delta').waitFor();
			await verify(page, 'fixed level', false);

			await visit('Two-layer');
			await page.getByTestId('scenario-fair').check();
			await page.locator('[data-testid=fair-line][data-path=ssp245]').waitFor({ timeout });
			await page.getByTestId('inspect').press('End');
			await page.locator('[data-testid=inspect][aria-valuetext="2300"]').waitFor();
			await verify(page, 'two-layer', edited);
			await page.getByTestId('scenario-step').check();
			await page.locator('[data-testid=status][data-scenario=step]').waitFor({ state: 'attached', timeout });
			await verify(page, 'step forcing', false);

			if (edited) {
				// A reload starts an unedited run. Look up the earlier one by its saved id.
				await visit('FaIR');
				await headline(true);
				await page.reload();
				await headline(false);
				await recorded.waitFor({ timeout });
				await verify(page, 'reloaded explorer', false);
				const saved = await page.evaluate((id) => globalThis.__wdm.runs.get(id), id);
				const flag = saved?.summary.find((s) => s.name === 'FaIR members outside the model range');
				expect(saved?.stored && flag?.unit === 'members' && flag.value === result.count, `missing count after reload: ${JSON.stringify(flag)}`);
				await visit('Runs');
				const row = page.locator(`[data-testid=runs] [data-run="${id}"]`);
				await row.getByText(`Outside FaIR’s physical range for ${result.count} members, starting in ${result.first}`).waitFor({ timeout });
				await row.getByTestId('open').click();
				await page.getByTestId('fair-domain').waitFor({ timeout });
				await verify(page, 'recorded run', true);
				return `${result.count} of ${result.members}, first in ${result.first}, count saved after reload`;
			}
		});
	}

	await check('fair-domain-budget', 'the budget warns once for the affected sketch and clears the warning for the next one', async () => {
		const page = await start('carbon-budget');
		const ready = page.locator('[data-testid=fair-status][data-status=ready]');
		await ready.waitFor({ timeout });
		await verify(page, 'initial budget', false);
		for (const scenario of ['ssp245', 'ssp126']) {
			await page.getByTestId('scenario').selectOption(scenario);
			await page.waitForFunction((id) => globalThis.__wdm?.carbonBudget?.recorded()?.scenario.id === id, scenario, { timeout });
			await ready.waitFor({ timeout });
			await verify(page, `budget ${scenario}`, scenario === 'ssp245');
		}
	});
};
