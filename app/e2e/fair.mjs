// The FaIR page, its worker and the run registry, against a direct run of the
// same WebAssembly module under Node and the Python golden files.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

/** Written out here, apart from the app's own statistics: sort, then interpolate between ranks. */
function percentile(values, p) {
	const sorted = [...values].sort((a, b) => a - b);
	const h = ((sorted.length - 1) * p) / 100;
	const low = Math.floor(h);
	return sorted[low] + (h - low) * (sorted[Math.ceil(h)] - sorted[low]);
}

async function nodeReference(appDir) {
	const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
	const wasm = readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm'));
	const ensemble = (await instantiate(wasm)).createEnsemble(pack('species_configs_properties.csv'), pack('calibrated_constrained_parameters.csv'));
	/** Warming of each member over 2081–2100 relative to its 1850–1900 mean; years are averages of their two ends. */
	const warming = (scenario, members) => {
		const input = ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack(`emissions_${scenario}.csv`)], forcing: pack('forcing_solar_volcanic.csv') });
		const out = ensemble.run(input, members ? { members } : {});
		input.free();
		const at = (m, year) => out.temperature[(m * out.timebounds + year - 1750) * out.layers];
		const mean = (m, from, to) => {
			let sum = 0;
			for (let year = from; year <= to; year += 1) sum += (at(m, year) + at(m, year + 1)) / 2;
			return sum / (to - from + 1);
		};
		return Array.from({ length: out.members }, (_, m) => mean(m, 2081, 2100) - mean(m, 1850, 1900));
	};
	return { warming, moduleSha256: createHash('sha256').update(wasm).digest('hex') };
}

export default async ({ appDir, check, expect, newContext, open }) => {
	const reference = await nodeReference(appDir);
	const page = await open('fair');
	/** Wait until the page shows a finished run of `scenario`. */
	const settled = async (p, scenario) => {
		await p.locator(`[data-testid=headline][data-scenario="${scenario}"]`).waitFor({ timeout: 60_000 });
		await p.locator('[data-testid=run-status][data-status=ready]').waitFor();
	};
	const shown = async (id) => Number((await page.getByTestId(id).textContent()).replace('−', '-'));
	const choose = async (scenario) => {
		await page.getByTestId('scenario').selectOption(scenario);
		await settled(page, scenario);
	};

	await check('fair-numbers', 'the 2081–2100 median and 5–95% range on the page equal a direct run of the module, for three scenarios', async () => {
		await settled(page, 'ssp245');
		expect((await page.getByTestId('scenario').locator('option').count()) === 8, 'expected eight scenarios');
		const seen = [];
		for (const scenario of ['ssp245', 'ssp119', 'ssp585']) {
			if (scenario !== 'ssp245') await choose(scenario);
			const members = reference.warming(scenario);
			for (const p of [50, 5, 95]) {
				const want = percentile(members, p).toFixed(2);
				const got = (await shown(`p${p}`)).toFixed(2);
				expect(got === want, `${scenario} p${p}: page ${got}, Node ${want}`);
			}
			// And unrounded, from the run behind the page.
			const exact = await page.evaluate(() => globalThis.__wdm.session.current.get().run.series.warming.periods[0].values);
			[5, 17, 50, 83, 95].forEach((p, k) => expect(Math.abs(exact[k] - percentile(members, p)) < 1e-12, `${scenario} p${p}: ${exact[k]} against ${percentile(members, p)}`));
			seen.push(`${scenario} ${await shown('p50')} [${await shown('p5')}, ${await shown('p95')}]`);
		}
		return seen.join(', ');
	});

	await check('fair-golden', 'member temperatures computed in the worker equal the Python FaIR golden file within 1e-10', async () => {
		const dir = join(appDir, '..', 'validation', 'fair', 'golden', 'fair-2.3');
		const entry = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).arrays.find((a) => a.run === 'deterministic' && a.name === 'temperature');
		const file = readFileSync(join(dir, entry.file));
		const member = entry.members[1];
		const got = await page.evaluate(async (start) => {
			const run = await globalThis.__wdm.fair.run({ scenario: 'ssp245', members: { start, count: 1 }, baseline: null, memberSeries: ['warming'] });
			return Array.from(run.series.warming.members);
		}, member);
		const [, members, steps, layers] = entry.shape;
		const first = (entry.scenarios.indexOf('ssp245') * members + 1) * steps;
		let worst = 0;
		got.forEach((value, t) => {
			const want = file.readDoubleLE((entry.offset + (first + t) * layers) * 8);
			if (value !== want) worst = Math.max(worst, Math.abs(value - want) / Math.max(Math.abs(value), Math.abs(want)));
		});
		expect(got.length === steps && worst < 1e-10, `worst relative error ${worst} over ${got.length} years`);
		return `member ${member}, ${steps} years, worst relative error ${worst.toExponential(1)}`;
	});

	await check('fair-recorded', 'the run is in the workspace store with its model, pack checksums and results, and survives a reload', async () => {
		await choose('ssp126');
		const note = page.locator('[data-testid=recorded][data-stored=true]');
		await note.waitFor({ timeout: 60_000 });
		const id = await note.getAttribute('data-run');
		const p50 = await shown('p50');
		await page.reload();
		await settled(page, 'ssp245');
		const { record, list } = await page.evaluate(async (run) => ({ record: await globalThis.__wdm.runs.get(run), list: await globalThis.__wdm.runs.list() }), id);
		const manifest = readFileSync(join(appDir, '..', 'packs', 'scenarios', 'manifest.json'));
		expect(record?.stored && record.scenario.id === 'ssp126', JSON.stringify(record));
		expect(record.model.crate === 'wdm-fair' && record.model.sha256 === reference.moduleSha256, JSON.stringify(record.model));
		expect(record.packs[0].sha256 === createHash('sha256').update(manifest).digest('hex'), JSON.stringify(record.packs));
		const median = record.summary.find((s) => s.name === 'warming 2081-2100 p50');
		expect(median.unit === '°C' && median.value.toFixed(2) === p50.toFixed(2), JSON.stringify(median));
		expect(list.available && list.runs.length >= 4, `${list.runs.length} runs listed`);
		return `${list.runs.length} runs recorded`;
	});

	await check('fair-latest-wins', 'choosing three scenarios in quick succession shows the last one, and the older runs are aborted', async () => {
		const outcome = await page.evaluate(async () => {
			const s = globalThis.__wdm.session;
			const results = await Promise.all(['ssp119', 'ssp370', 'ssp460'].map((scenario) => s.select({ scenario })));
			return { finished: results.map((r) => r !== null), shown: s.current.get().run.inputs.scenario };
		});
		expect(JSON.stringify(outcome) === JSON.stringify({ finished: [false, false, true], shown: 'ssp460' }), JSON.stringify(outcome));
		await settled(page, 'ssp460');
	});

	await check('fair-not-stuck', 'a small request made during a full run is answered before the full run ends', async () => {
		const order = await page.evaluate(async () => {
			const done = [];
			const fair = globalThis.__wdm.fair;
			const full = fair.run({ scenario: 'ssp585', outputs: ['warming', 'forcing'] }).then(() => done.push('full'));
			const small = fair.run({ scenario: 'ssp585', members: { start: 0, count: 8 } }).then(() => done.push('small'));
			await Promise.all([full, small]);
			return done;
		});
		expect(order.join() === 'small,full', order.join());
	});

	await check('fair-edited', 'an edited pathway runs in the worker and warms less', async () => {
		const [base, cut] = await page.evaluate(async () => {
			const fair = globalThis.__wdm.fair;
			const edits = [{ kind: 'scale', species: 'CO2 FFI', from: 2030, to: 2299, factor: 0 }];
			const runs = await Promise.all([fair.run({ scenario: 'ssp585' }), fair.run({ scenario: 'ssp585', edits })]);
			return runs.map((r) => r.series.warming.periods[0].values[2]);
		});
		expect(cut < base - 1, `${cut} against ${base}`);
		return `SSP5-8.5 median ${base.toFixed(2)} °C; without fossil CO2 from 2030, ${cut.toFixed(2)} °C`;
	});

	await check('fair-tampered', 'a pack file that does not match its checksum is refused, with a message', async () => {
		const context = await newContext();
		await context.route('**/model-packs/scenarios/emissions_historical.csv', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace('1750', '1751') });
		});
		const bad = await open('fair', { context });
		const alert = bad.getByRole('alert').first();
		await alert.waitFor({ timeout: 30_000 });
		const text = await alert.textContent();
		expect(/emissions_historical\.csv.*does not match the checksum/.test(text), text);
		expect((await bad.getByTestId('headline').count()) === 0, 'numbers are shown anyway');
	});

	await check('fair-second-tab', 'with the workspace owned by another tab the page still works, and its run leads to the same run of that tab once it closes', async () => {
		const context = await newContext();
		const owner = await open('fair', { context });
		await owner.locator('[data-testid=recorded][data-stored=true]').waitFor({ timeout: 60_000 });
		const id = await owner.getByTestId('recorded').getAttribute('data-run');
		const second = await open('fair', { context });
		await second.locator('[data-testid=recorded][data-stored=false]').waitFor({ timeout: 60_000 });
		const list = await second.evaluate(() => globalThis.__wdm.runs.list());
		expect(!list.available && list.runs.length === 1 && /another tab/.test(list.reason), JSON.stringify(list));
		await owner.close();
		await second.locator('[data-testid=recorded][data-stored=true]').waitFor({ timeout: 30_000 });
		const after = await second.evaluate(() => globalThis.__wdm.runs.list());
		expect(after.available && after.runs.length === 1 && after.runs[0].id === id, JSON.stringify(after));
		expect((await second.getByTestId('recorded').getAttribute('data-run')) === id, 'the page names a record that is gone');
	});

	await check('fair-chart', 'the plume is drawn with a description, and its table holds the run’s numbers', async () => {
		const label = await page.getByRole('img', { name: /Global surface warming/ }).getAttribute('aria-label');
		expect(/The median goes from/.test(label), label);
		const figure = page.locator('figure').filter({ hasText: 'Global surface warming' });
		await figure.getByText('Data table').click();
		await figure.getByRole('table').waitFor();
		const row = figure.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '2100', exact: true }) });
		const cells = await row.getByRole('cell').allTextContents();
		const want = await page.evaluate(() => {
			const { years, series } = globalThis.__wdm.session.current.get().run;
			return series.warming.bands.map((b) => b[years.indexOf(2100)].toFixed(2));
		});
		expect(cells.join() === [want[2], `${want[0]} to ${want[4]}`, `${want[1]} to ${want[3]}`].join(), `${cells} against ${want}`);
	});
};
