// The observations page against its pack. The expected numbers are worked out
// here from the CSV files and a direct run of the model, apart from the app's code.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

const fixed = (value, digits) => value.toFixed(digits).replace('-', '−');
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

function readPack(appDir) {
	const dir = join(appDir, '..', 'packs', 'observations');
	const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
	const series = {};
	for (const file of manifest.files) {
		const [head, ...lines] = readFileSync(join(dir, file.path), 'utf8').trim().split('\n');
		if (!head.startsWith('year,')) continue;
		// Year, value and, counted from the end, status: no quoting to deal with.
		series[file.id] = new Map(lines.map((l) => l.split(',')).filter((c) => c.at(-2) === 'complete').map((c) => [Number(c[0]), Number(c[1])]));
	}
	return { dir, manifest, series };
}
const over = (s, from, to) => mean(Array.from({ length: to - from + 1 }, (_, i) => s.get(from + i)));
/** The newest year that two of the series have. */
const newestShared = (all) => all.map((s) => Math.max(...s.keys())).sort((a, b) => b - a)[1];
/** The means over ten years of the series that have all ten. */
const decades = (all, to) => all.map((s) => over(s, to - 9, to)).filter(Number.isFinite);
const shifted = (s, by) => new Map([...s].map(([y, v]) => [y, v + by]));

/** The three headline datasets on 1850–1900: HadCRUT5 by its own mean, two through the IGCC mean of 1981–2010. */
function temperature(series) {
	const { 'temperature-hadcrut5': own, 'temperature-igcc': igcc } = series;
	const anchor = over(igcc, 1981, 2010) - over(igcc, 1850, 1900);
	return [shifted(own, -over(own, 1850, 1900)), ...['era5', 'jma'].map((n) => series[`temperature-${n}`]).map((s) => shifted(s, anchor - over(s, 1981, 2010)))];
}

export default async ({ appDir, check, expect, newContext, open }) => {
	const { manifest, series } = readPack(appDir);
	const page = await open('observations');
	const section = (id) => page.getByTestId(`indicator-${id}`);
	const text = (id, test) => section(id).getByTestId(test).textContent();
	const same = (got, want, what) => expect(got === want, `${what}: page ${got}, pack ${want}`);
	await section('temperature').waitFor({ timeout: 30_000 });

	await check('observations-temperature', 'warming in the newest year, over ten years and since 1961–1990 equals a separate calculation from the pack', async () => {
		const all = temperature(series);
		const year = newestShared(all);
		const now = all.map((s) => s.get(year)).filter(Number.isFinite);
		same(await section('temperature').getByTestId('headline').getAttribute('data-year'), String(year), 'year');
		same(await text('temperature', 'latest'), fixed(mean(now), 2), 'mean');
		same(await text('temperature', 'low'), fixed(Math.min(...now), 2), 'low');
		same(await text('temperature', 'high'), fixed(Math.max(...now), 2), 'high');
		const decade = decades(all, year);
		same(await text('temperature', 'decade'), fixed(mean(decade), 2), 'decade');
		same(await text('temperature', 'decade-low'), fixed(Math.min(...decade), 2), 'decade low');
		same(await text('temperature', 'decade-high'), fixed(Math.max(...decade), 2), 'decade high');
		same(await text('temperature', 'change'), `+${fixed(mean(all.map((s) => s.get(year) - over(s, 1961, 1990)).filter(Number.isFinite)), 2)}`, 'change');
		return `${year}: ${fixed(mean(now), 2)} °C (${fixed(Math.min(...now), 2)} to ${fixed(Math.max(...now), 2)}); ten years ${fixed(mean(decade), 2)} °C`;
	});

	await check('observations-others', 'the headline of every other indicator equals the pack', async () => {
		const seen = [];
		const one = async (id, digits, s, baseline = 0) => {
			const year = Math.max(...s.keys());
			same(await section(id).getByTestId('headline').getAttribute('data-year'), String(year), `${id} year`);
			same(await text(id, 'latest'), fixed(s.get(year) - baseline, digits), id);
			seen.push(`${id} ${fixed(s.get(year) - baseline, digits)}`);
		};
		await one('co2', 1, series['co2-noaa-global']);
		await one('ch4', 0, series['ch4-noaa-global']);
		await one('n2o', 1, series['n2o-noaa-global']);
		await one('arctic-sea-ice', 2, series['arctic-sea-ice-osisaf']);
		await one('antarctic-sea-ice', 2, series['antarctic-sea-ice-osisaf']);
		await one('glaciers', 1, series['glaciers-wgms']);
		// The newest year that two of the datasets have, each on its own mean over the common baseline.
		const several = async (id, names, from, to) => {
			const all = names.map((n) => shifted(series[n], -over(series[n], from, to)));
			const year = newestShared(all);
			const now = all.map((s) => s.get(year)).filter(Number.isFinite);
			same(await section(id).getByTestId('headline').getAttribute('data-year'), String(year), `${id} year`);
			same(await text(id, 'latest'), fixed(mean(now), 0), id);
			same(await text(id, 'low'), fixed(Math.min(...now), 0), `${id} low`);
			same(await text(id, 'high'), fixed(Math.max(...now), 0), `${id} high`);
			seen.push(`${id} ${fixed(mean(now), 0)}`);
		};
		await several('sea-level', ['sea-level-altimetry-igcc', 'sea-level-altimetry-noaa'], 1995, 2014);
		await several('ocean-heat', ['ocean-heat-jma', 'ocean-heat-igcc'], 2005, 2014);
		const igcc = series['co2-igcc'];
		same(await text('co2', 'percent'), fixed((igcc.get(Math.max(...igcc.keys())) / igcc.get(1750) - 1) * 100, 0), 'CO2 above 1750');
		return seen.join(', ');
	});

	await check('observations-human-induced', 'human-induced warming is quoted from the pack, with its range and its source', async () => {
		const file = manifest.files.find((f) => f.indicator === 'human-induced-warming');
		const got = await section('temperature').getByTestId('human-induced').textContent();
		const rows = readFileSync(join(appDir, '..', 'packs', 'observations', file.path), 'utf8').trim().split('\n').slice(1);
		for (const row of rows) {
			const [, , value, lower, upper] = row.split(',').map(Number);
			expect(got.includes(`${value.toFixed(2)} °C, 5–95% range ${lower.toFixed(2)} to ${upper.toFixed(2)} °C`), `${row}: ${got}`);
		}
		expect(got.includes('assessed, not observed') && got.includes(file.licence.name), got);
	});

	await check('observations-baselines', 'the page says which datasets were shifted, over which years, and by how much', async () => {
		await section('temperature').getByText('Datasets and baselines').click();
		const method = (await section('temperature').getByTestId('method').textContent()).replace(/\s+/g, ' ');
		expect(/ERA5, JMA global temperature do not cover 1850–1900/.test(method) && /mean over 1981–2010 equals that of IGCC multi-dataset mean/.test(method), method);
		const row = section('temperature').locator('tr[data-dataset=temperature-jma]');
		const raw = series['temperature-jma'];
		const offset = temperature(series)[2].get(2000) - raw.get(2000);
		expect((await row.textContent()).includes(`${fixed(offset, 3)} (by overlap)`), `${await row.textContent()} against ${offset}`);
		expect((await row.textContent()).includes('1991–2020 mean'), 'the published baseline is missing');
	});

	await check('observations-provenance', 'every dataset shows its version, licence and citation from the manifest, and nothing non-commercial is there', async () => {
		for (const file of manifest.files.filter((f) => series[f.id])) {
			const about = section(file.indicator).locator(`[data-about="${file.id}"]`);
			const got = (await about.textContent()).replace(/\s+/g, ' ');
			for (const key of ['version', 'citation', 'transformation', 'retrieved']) expect(got.includes(file[key].replace(/\s+/g, ' ')), `${file.id}: no ${key}`);
			expect(got.includes(file.licence.name) && got.includes(file.source[0].url), `${file.id}: no licence or source`);
			expect(!/NC|non-commercial/i.test(file.licence.id), `${file.id}: ${file.licence.id}`);
		}
		const left = await page.locator('#left-out').textContent();
		for (const { name, reason } of manifest.excluded) expect(left.includes(name) && left.includes(reason), `${name} is not explained`);
		return `${Object.keys(series).length} series, ${manifest.excluded.length} left out with reasons`;
	});

	await check('observations-charts', 'every indicator has a described chart, and the temperature table holds the numbers', async () => {
		const count = await page.locator('section[data-testid^=indicator-] svg[role=img]').count();
		expect(count === 9, `${count} charts`);
		const label = await section('temperature').getByRole('img').getAttribute('aria-label');
		expect(/4 datasets/.test(label), label);
		await section('temperature').getByText('Data table', { exact: true }).click();
		const row = section('temperature').getByRole('row').filter({ has: page.getByRole('rowheader', { name: '1900', exact: true }) });
		const cells = await row.getByRole('cell').allTextContents();
		const columns = await section('temperature').locator('figure thead th').allTextContents();
		const [had, , jma] = temperature(series);
		const want = { 'HadCRUT5 analysis': had, 'IGCC multi-dataset mean': shifted(series['temperature-igcc'], -over(series['temperature-igcc'], 1850, 1900)), 'JMA global temperature': jma };
		for (const [name, s] of Object.entries(want)) same(cells[columns.indexOf(name) - 1], fixed(s.get(1900), 2), `${name} 1900`);
		same(cells[columns.indexOf('ERA5') - 1], '–', 'ERA5 before it starts');
	});

	await check('observations-download', 'the CSV, fetched with the keyboard, has every row, on both baselines', async () => {
		const button = section('temperature').getByRole('button', { name: /Download CSV/ });
		await button.focus();
		const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
		const lines = readFileSync(await download.path(), 'utf8').trim().split('\n');
		const rows = manifest.files.filter((f) => f.indicator === 'temperature').reduce((n, f) => n + f.rows, 0);
		expect(download.suggestedFilename() === 'temperature.csv' && lines.length === rows + 1, `${download.suggestedFilename()}, ${lines.length} lines for ${rows} rows`);
		const cells = lines.find((l) => l.startsWith('HadCRUT5 analysis,2000,')).split(',');
		const raw = series['temperature-hadcrut5'];
		expect(Math.abs(Number(cells[2]) - temperature(series)[0].get(2000)) < 1e-5 && Math.abs(Number(cells[7]) - raw.get(2000)) < 1e-5, cells.join());
	});

	await check('observations-model', 'the FaIR numbers beside the observations equal a direct run of the module, and the page says it was calibrated to them', async () => {
		await page.locator('[data-testid=model-status][data-status=ready]').waitFor({ timeout: 60_000 });
		const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
		const ensemble = (await instantiate(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm')))).createEnsemble(
			pack('species_configs_properties.csv'),
			pack('calibrated_constrained_parameters.csv')
		);
		const out = ensemble.run(ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack('emissions_ssp245.csv')], forcing: pack('forcing_solar_volcanic.csv') }), {});
		const at = (m, year) => out.temperature[(m * out.timebounds + year - 1750) * out.layers];
		const period = (m, from, to) => mean(Array.from({ length: to - from + 1 }, (_, i) => (at(m, from + i) + at(m, from + i + 1)) / 2));
		const to = newestShared(temperature(series));
		const warming = Array.from({ length: out.members }, (_, m) => period(m, to - 9, to) - period(m, 1850, 1900)).sort((a, b) => a - b);
		const percentile = (p) => {
			const h = ((warming.length - 1) * p) / 100;
			const low = Math.floor(h);
			return warming[low] + (h - low) * (warming[Math.ceil(h)] - warming[low]);
		};
		for (const p of [5, 50, 95]) same(await page.getByTestId(`model-p${p}`).textContent(), fixed(percentile(p), 2), `p${p}`);
		same(await page.getByTestId('observed-decade').textContent(), await text('temperature', 'decade'), 'observed decade');
		const gases = ['co2-noaa-global', 'co2-igcc'].map((n) => series[n]);
		const co2 = mean(decades(gases, newestShared(gases)));
		same(await page.getByTestId('observed-co2').textContent(), fixed(co2, 1), 'observed CO2');
		const model = Number(await page.getByTestId('model-co2-p50').textContent());
		expect(Math.abs(model - co2) < 10, `model CO2 ${model}, observed ${co2}`);
		const note = await page.getByTestId('calibration-note').textContent();
		expect(/not independent evidence/.test(note) && /observed warming/.test(note), note);
		expect((await page.locator('#model svg[role=img]').count()) === 2, 'expected two model charts');
		return `model ${fixed(percentile(50), 2)} °C (${fixed(percentile(5), 2)} to ${fixed(percentile(95), 2)}), CO2 ${model} ppm against ${fixed(co2, 1)}`;
	});

	await check('observations-tampered', 'a file that does not match its checksum is refused, with a message and no numbers', async () => {
		const context = await newContext();
		await context.route('**/model-packs/observations/data/co2-igcc.csv', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()).replace('278', '279') });
		});
		const bad = await open('observations', { context });
		const alert = bad.getByRole('alert').first();
		await alert.waitFor({ timeout: 30_000 });
		expect(/co2-igcc\.csv.*does not match the checksum/.test(await alert.textContent()), await alert.textContent());
		expect((await bad.getByTestId('headline').count()) === 0, 'numbers are shown anyway');
	});

	await check('observations-stale', 'a dataset that could not be refreshed is marked', async () => {
		const context = await newContext();
		await context.route('**/model-packs/observations/manifest.json', async (route) => {
			const response = await route.fetch();
			const changed = await response.json();
			changed.files.find((f) => f.id === 'glaciers-wgms').check = { state: 'stale', date: '2030-01-07', error: 'unreachable' };
			await route.fulfill({ response, json: changed });
		});
		const other = await open('observations', { context });
		const note = other.getByTestId('indicator-glaciers').getByText('Not refreshed');
		await note.waitFor({ timeout: 30_000 });
		const others = manifest.files.filter((f) => f.id !== 'glaciers-wgms' && f.check.state === 'stale' && series[f.id]).length;
		expect((await other.getByText('Not refreshed').count()) === others + 1, 'the wrong number of datasets is marked');
	});

	await check('observations-narrow', 'at phone width nothing makes the page scroll sideways', async () => {
		await page.setViewportSize({ width: 360, height: 740 });
		await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
		const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		expect(wide <= 0, `${wide} px too wide`);
	});
};
