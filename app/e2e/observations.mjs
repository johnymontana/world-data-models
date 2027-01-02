// The observations page against its pack. The expected numbers are worked out
// here from the CSV files and a direct run of the model, apart from the app's code.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiate } from '../../crates/wdm-fair/js/wdm-fair.mjs';

/** As the page writes numbers: a true minus sign, and none before a zero. */
const fixed = (value, digits) => value.toFixed(digits).replace(/^-(?=0*\.?0*$)/, '').replace('-', '−');
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

export function readPack(appDir) {
	const dir = join(appDir, '..', 'packs', 'observations');
	const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
	const series = {};
	/** The year that was still running, for those that have one. */
	const unfinished = {};
	for (const file of manifest.files) {
		const [head, ...lines] = readFileSync(join(dir, file.path), 'utf8').trim().split('\n');
		if (!head.startsWith('year,')) continue;
		// Year, value and, counted from the end, status: no quoting to deal with.
		const rows = lines.map((l) => l.split(',')).map((c) => ({ year: Number(c[0]), value: Number(c[1]), status: c.at(-2), months: c.at(-1) }));
		series[file.id] = new Map(rows.filter((r) => r.status === 'complete').map((r) => [r.year, r.value]));
		unfinished[file.id] = rows.find((r) => r.status === 'partial');
	}
	return { manifest, series, unfinished };
}
const over = (s, from, to) => mean(Array.from({ length: to - from + 1 }, (_, i) => s.get(from + i)));
/** The newest year that two of the series have. */
const newestShared = (all) => all.map((s) => Math.max(...s.keys())).sort((a, b) => b - a)[1];
/** The means over ten years of the series that have all ten. */
const decades = (all, to) => all.map((s) => over(s, to - 9, to)).filter(Number.isFinite);
const shifted = (s, by) => new Map([...s].map(([y, v]) => [y, v + by]));

const last = (s) => Math.max(...s.keys());
const signed = (value, digits) => (value > 0 ? '+' : '') + fixed(value, digits);

/** The period each "change since" is from, and the decimals shown, written down apart from the app's own list. */
const CHANGES = {
	temperature: [1961, 1990, 2, ['temperature-hadcrut5', 'temperature-era5', 'temperature-jma']],
	co2: [1981, 1990, 1, ['co2-noaa-global']],
	ch4: [1985, 1994, 0, ['ch4-noaa-global']],
	n2o: [2001, 2010, 1, ['n2o-noaa-global']],
	'sea-level': [1993, 2002, 0, ['sea-level-altimetry-igcc', 'sea-level-altimetry-noaa']],
	'ocean-heat': [1971, 1980, 0, ['ocean-heat-jma', 'ocean-heat-igcc']],
	'arctic-sea-ice': [1981, 2010, 2, ['arctic-sea-ice-osisaf']],
	'antarctic-sea-ice': [1981, 2010, 2, ['antarctic-sea-ice-osisaf']],
	glaciers: [1991, 2000, 1, ['glaciers-wgms']]
};

/** The three headline datasets on 1850–1900: HadCRUT5 by its own mean, two through the IGCC mean of 1981–2010. */
function temperature(series) {
	const { 'temperature-hadcrut5': own, 'temperature-igcc': igcc } = series;
	const anchor = over(igcc, 1981, 2010) - over(igcc, 1850, 1900);
	return [shifted(own, -over(own, 1850, 1900)), ...['era5', 'jma'].map((n) => series[`temperature-${n}`]).map((s) => shifted(s, anchor - over(s, 1981, 2010)))];
}

/** Independent calculation from the CSV files, shared with the start page check. */
export function temperatureHeadline(series) {
	const all = temperature(series);
	const year = newestShared(all);
	const now = all.map((s) => s.get(year)).filter(Number.isFinite);
	return { year, latest: fixed(mean(now), 2), low: fixed(Math.min(...now), 2), high: fixed(Math.max(...now), 2) };
}

export default async ({ appDir, check, expect, newContext, open }) => {
	const { manifest, series, unfinished } = readPack(appDir);
	const page = await open('observations');
	const section = (id) => page.getByTestId(`indicator-${id}`);
	const text = (id, test) => section(id).getByTestId(test).textContent();
	const same = (got, want, what) => expect(got === want, `${what}: page ${got}, pack ${want}`);
	const title = (id) => manifest.files.find((f) => f.id === id).title;
	const modelReady = (p) => p.locator('[data-testid=model-status][data-status=ready]').waitFor({ timeout: 60_000 });
	await section('temperature').waitFor({ timeout: 30_000 });

	await check('observations-temperature', 'warming in the newest year and over ten years equals a separate calculation from the pack', async () => {
		const { year, latest, low, high } = temperatureHeadline(series);
		same(await section('temperature').getByTestId('headline').getAttribute('data-year'), String(year), 'year');
		same(await text('temperature', 'latest'), latest, 'mean');
		same(await text('temperature', 'low'), low, 'low');
		same(await text('temperature', 'high'), high, 'high');
		const decade = decades(temperature(series), year);
		same(await text('temperature', 'decade'), fixed(mean(decade), 2), 'decade');
		same(await text('temperature', 'decade-low'), fixed(Math.min(...decade), 2), 'decade low');
		same(await text('temperature', 'decade-high'), fixed(Math.max(...decade), 2), 'decade high');
		return `${year}: ${latest} °C (${low} to ${high}); ten years ${fixed(mean(decade), 2)} °C`;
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
		for (const [id, digits, unit] of [['co2', 1, 'ppm'], ['ch4', 0, 'ppb'], ['n2o', 1, 'ppb']]) {
			const s = series[`${id}-igcc`];
			const now = s.get(last(s));
			const got = (await text(id, 'preindustrial')).replace(/\s+/g, ' ').trim();
			const want = `The IGCC assessment has ${fixed(s.get(1750), digits)} ${unit} in 1750 and ${fixed(now, digits)} in ${last(s)}: ${fixed((now / s.get(1750) - 1) * 100, 0)}% more.`;
			same(got, want, `${id} since 1750`);
		}
		return seen.join(', ');
	});

	await check('observations-change', 'the change since the reference period, with its range, equals the pack for every indicator', async () => {
		const seen = [];
		for (const [id, [from, to, digits, names]] of Object.entries(CHANGES)) {
			const all = names.map((n) => series[n]);
			const year = all.length > 1 ? newestShared(all) : last(all[0]);
			const changes = all.map((s) => s.get(year) - over(s, from, to)).filter(Number.isFinite);
			same(await text(id, 'change'), signed(mean(changes), digits), `${id} change`);
			expect((await section(id).textContent()).includes(`Change since the ${from}–${to} mean`), `${id}: the page does not say since ${from}–${to}`);
			if (changes.length > 1) {
				same(await text(id, 'change-low'), signed(Math.min(...changes), digits), `${id} lowest change`);
				same(await text(id, 'change-high'), signed(Math.max(...changes), digits), `${id} highest change`);
			} else expect((await section(id).getByTestId('change-low').count()) === 0, `${id}: a range from one dataset`);
			seen.push(`${id} ${signed(mean(changes), digits)}`);
		}
		const indicators = await page.locator('section[data-testid^=indicator-]').count();
		expect(seen.length === indicators, `${indicators} indicators on the page, ${seen.length} checked`);
		return seen.join(', ');
	});

	await check('observations-datasets', 'the table of datasets has each one’s years, newest full year and unfinished year as in the pack', async () => {
		// What is added to each series; the rest are shown as published.
		const added = Object.fromEntries(Object.keys(series).map((id) => [id, 0]));
		const own = (id, from, to) => (added[id] = -over(series[id], from, to));
		own('temperature-hadcrut5', 1850, 1900);
		own('temperature-igcc', 1850, 1900);
		const overlap = (id, from, to, level) => (added[id] = level - over(series[id], from, to));
		for (const id of ['temperature-era5', 'temperature-jma']) overlap(id, 1981, 2010, over(series['temperature-igcc'], 1981, 2010) + added['temperature-igcc']);
		const altimetry = ['sea-level-altimetry-igcc', 'sea-level-altimetry-noaa'];
		for (const id of altimetry) own(id, 1995, 2014);
		overlap('sea-level-tide-gauges', 1993, 2010, mean(altimetry.map((id) => over(series[id], 1993, 2010) + added[id])));
		for (const id of ['ocean-heat-jma', 'ocean-heat-igcc']) own(id, 2005, 2014);
		for (const { id, indicator } of manifest.files.filter((f) => series[f.id])) {
			const digits = CHANGES[indicator][2];
			const table = section(indicator).getByTestId('datasets');
			const columns = await table.locator('thead th').allTextContents();
			const cells = await table.locator(`tr[data-dataset="${id}"] > *`).allTextContents();
			const cell = (name) => cells[columns.indexOf(name)];
			const s = series[id];
			same(cell('Years'), `${Math.min(...s.keys())}–${last(s)}`, `${id} years`);
			same(cell('Newest full year'), fixed(s.get(last(s)) + added[id], digits), `${id} newest full year`);
			const now = unfinished[id];
			if (now) same(cell('Unfinished year'), `${fixed(now.value + added[id], digits)} (${now.year}, ${now.months ? `${now.months} months` : 'preliminary'})`, `${id} unfinished year`);
			else expect([undefined, '–'].includes(cell('Unfinished year')), `${id} has no unfinished year, page ${cell('Unfinished year')}`);
			if (columns.includes('Added to it')) expect(cell('Added to it').startsWith(fixed(added[id], digits + 1)), `${id}: page adds ${cell('Added to it')}, expected ${added[id]}`);
		}
	});

	await check('observations-descriptions', 'each chart’s description gives the years and last values that its data table has', async () => {
		for (const id of Object.keys(CHANGES)) {
			const figure = section(id).locator('figure');
			const description = await figure.locator('p.visually-hidden').first().textContent();
			await figure.getByText('Data table', { exact: true }).click();
			const table = figure.locator('table');
			await table.waitFor();
			const columns = await table.locator('thead th').allTextContents();
			const rows = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent.trim())));
			for (const { id: dataset, title } of manifest.files.filter((f) => f.indicator === id)) {
				const filled = rows.filter((r) => r[columns.indexOf(title)] !== '–');
				const want = `${title}: ${filled[0][0]} to ${filled.at(-1)[0]}, ending at ${filled.at(-1)[columns.indexOf(title)]}`;
				expect(description.includes(want), `${dataset}: the table has "${want}", the description says "${description}"`);
			}
			await figure.getByText('Data table', { exact: true }).click();
		}
	});

	await check('observations-human-induced', 'human-induced warming is quoted from the pack, with its range and its source', async () => {
		const file = manifest.files.find((f) => f.indicator === 'human-induced-warming');
		const got = await section('temperature').getByTestId('human-induced').textContent();
		const rows = readFileSync(join(appDir, '..', 'packs', 'observations', file.path), 'utf8').trim().split('\n').slice(1);
		expect(file.uncertainty.startsWith('Likely range'), `the pack calls the range: ${file.uncertainty}`);
		for (const row of rows) {
			const [, , value, lower, upper] = row.split(',').map(Number);
			expect(got.includes(`${value.toFixed(2)} °C, likely range ${lower.toFixed(1)} to ${upper.toFixed(1)} °C`), `${row}: ${got}`);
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
			const label = await about.locator('.licence').textContent();
			expect(label.startsWith(`Licence of ${file.title}: `) && !/non-commercial|not recognised/.test(label), `${file.id}: ${label}`);
			expect(file.licence.spdx && !/NC|non-commercial/i.test(file.licence.spdx), `${file.id}: ${file.licence.spdx}`);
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
		await row.waitFor();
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
		// Versions and citations can contain commas and doubled quotes.
		const [header, ...data] = lines.map((line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2]));
		for (const file of manifest.files.filter((f) => f.indicator === 'temperature')) {
			const records = data.filter((row) => row[0] === file.title);
			same(records.length, file.rows, `${file.id} downloaded rows`);
			for (const row of records) {
				same(row[header.indexOf('licence')], file.licence.spdx, `${file.id} licence for ${row[1]}`);
				same(row[header.indexOf('citation')], file.citation, `${file.id} citation for ${row[1]}`);
				same(row[header.indexOf('source')], file.source.map((s) => s.url).join(' '), `${file.id} source for ${row[1]}`);
			}
		}
		const cells = lines.find((l) => l.startsWith('HadCRUT5 analysis,2000,')).split(',');
		const raw = series['temperature-hadcrut5'];
		expect(Math.abs(Number(cells[2]) - temperature(series)[0].get(2000)) < 1e-5 && Math.abs(Number(cells[7]) - raw.get(2000)) < 1e-5, cells.join());
	});

	await check('observations-model', 'the numbers and CO₂ years outside the range agree with a direct FaIR run, and the page explains the calibration', async () => {
		await modelReady(page);
		const pack = (name) => readFileSync(join(appDir, '..', 'packs', 'scenarios', name), 'utf8');
		const ensemble = (await instantiate(readFileSync(join(appDir, 'src', 'lib', 'models', 'wasm', 'wdm-fair.wasm')))).createEnsemble(
			pack('species_configs_properties.csv'),
			pack('calibrated_constrained_parameters.csv')
		);
		const out = ensemble.run(ensemble.createScenario({ emissions: [pack('emissions_historical.csv'), pack('emissions_ssp245.csv')], forcing: pack('forcing_solar_volcanic.csv') }), { concentration: true, species: ['CO2'] });
		const warmth = (m, year) => out.temperature[(m * out.timebounds + year - 1750) * out.layers];
		const carbon = (m, year) => out.concentration[m * out.timebounds + year - 1750];
		const period = (at, m, from, to) => mean(Array.from({ length: to - from + 1 }, (_, i) => (at(m, from + i) + at(m, from + i + 1)) / 2));
		const members = (value) => Array.from({ length: out.members }, (_, m) => value(m)).sort((a, b) => a - b);
		const to = newestShared(temperature(series));
		const warming = members((m) => period(warmth, m, to - 9, to) - period(warmth, m, 1850, 1900));
		const percentile = (values, p) => {
			const h = ((values.length - 1) * p) / 100;
			const low = Math.floor(h);
			return values[low] + (h - low) * (values[Math.ceil(h)] - values[low]);
		};
		const shown = (test) => page.getByTestId(test).textContent();
		for (const p of [5, 50, 95]) same(await shown(`model-p${p}`), fixed(percentile(warming, p), 2), `p${p}`);
		const observed = decades(temperature(series), to);
		same(await shown('observed-decade-low'), fixed(Math.min(...observed), 2), 'observed low');
		same(await shown('observed-decade-high'), fixed(Math.max(...observed), 2), 'observed high');
		same(await shown('inside'), String(observed.filter((v) => v >= percentile(warming, 5) && v <= percentile(warming, 95)).length), 'datasets inside the range');
		same(await page.getByTestId('observed-decade').textContent(), await text('temperature', 'decade'), 'observed decade');
		const noaa = series['co2-noaa-global'];
		const end = last(noaa);
		const co2 = over(noaa, end - 9, end);
		const ppm = members((m) => period(carbon, m, end - 9, end));
		expect((await shown('model-co2')).includes(`${end - 9}–${end}`), 'CO2 comparison does not cover the last ten complete NOAA years');
		same(await shown('observed-co2'), fixed(co2, 1), 'observed CO2');
		for (const p of [5, 50, 95]) same(await shown(`model-co2-p${p}`), fixed(percentile(ppm, p), 1), `CO2 p${p}`);
		const inside = (v, values) => v >= percentile(values, 5) && v <= percentile(values, 95);
		same(await shown('co2-position'), inside(co2, ppm) ? 'inside' : 'outside', 'NOAA decade in the FaIR range');
		const outside = [];
		for (const [year, value] of noaa) {
			if (year <= 2022) continue;
			const annual = members((m) => period(carbon, m, year, year));
			if (!inside(value, annual)) outside.push(year);
		}
		same(await shown('co2-outside-years'), outside.join(', ') || 'none', 'complete NOAA years outside the FaIR range after 2022');
		const chart = page.locator('#model').getByRole('img', { name: /CO₂ concentration/ });
		const label = await chart.getAttribute('aria-label');
		for (const id of ['co2-noaa-global', 'co2-igcc']) expect(label.includes(title(id)), `${id} missing from ${label}`);
		const note = await page.getByTestId('calibration-note').textContent();
		expect(/not independent evidence/.test(note) && /observed warming/.test(note), note);
		const emissions = await shown('emissions-note');
		expect(/N₂O and most other gases/.test(emissions) && /observed in 2019/.test(emissions), emissions);
		expect((await page.locator('#model svg[role=img]').count()) === 2, 'expected two model charts');
		return `model ${fixed(percentile(warming, 50), 2)} °C (${fixed(percentile(warming, 5), 2)} to ${fixed(percentile(warming, 95), 2)}), CO2 ${fixed(percentile(ppm, 50), 1)} ppm (${fixed(percentile(ppm, 5), 1)} to ${fixed(percentile(ppm, 95), 1)}) against ${fixed(co2, 1)}, outside years ${outside.join(', ') || 'none'}`;
	});

	await check('observations-co2-headline', 'only complete years of the headline series count, even when the two global means differ', async () => {
		// The two real decade means round to the same tenth. Give the headline a
		// distinct decade below the range and one later, unfinished year.
		const body = [
			'year,value,lower,upper,unit,baseline,status,months',
			...Array.from({ length: 10 }, (_, i) => `${2014 + i},${300 + i},,,ppm,,complete,12`),
			'2024,310,,,ppm,,partial,3'
		].join('\n');
		const changed = structuredClone(manifest);
		const file = changed.files.find((f) => f.id === 'co2-noaa-global');
		Object.assign(file, {
			title: 'Synthetic global mean', first: 2014, last: 2024, lastComplete: 2023, rows: 11,
			bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex')
		});
		const context = await newContext();
		await context.route('**/model-packs/observations/manifest.json', (route) => route.fulfill({ json: changed }));
		await context.route(`**/model-packs/observations/${file.path}`, (route) => route.fulfill({ contentType: 'text/csv', body }));
		const other = await open('observations', { context });
		await modelReady(other);
		same(await other.getByTestId('observed-co2').textContent(), '304.5', 'synthetic 2014–2023 mean');
		same(await other.getByTestId('co2-position').textContent(), 'outside', 'synthetic decade below the range');
		same(await other.getByTestId('co2-outside-years').textContent(), '2023', 'only complete years after 2022');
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

	const withManifest = async (change) => {
		const context = await newContext();
		await context.route('**/model-packs/observations/manifest.json', async (route) => {
			const response = await route.fetch();
			const changed = await response.json();
			change(changed);
			await route.fulfill({ response, json: changed });
		});
		return open('observations', { context });
	};

	for (const missing of ['temperature-igcc', 'co2-noaa-global']) {
		await check(`observations-missing-${missing}`, `without ${missing} the page explains the gap and keeps the other indicators`, async () => {
			const other = await withManifest((changed) => {
				changed.files = changed.files.filter((f) => f.id !== missing);
			});
			await modelReady(other);
			for (const id of Object.keys(CHANGES)) {
				const indicator = other.getByTestId(`indicator-${id}`);
				await indicator.getByRole('img').waitFor();
				if (id === 'co2' && missing === 'co2-noaa-global') continue;
				expect(await indicator.getByTestId('latest').isVisible(), `no ${id} headline without ${missing}`);
			}
			if (missing === 'temperature-igcc') {
				const t = other.getByTestId('indicator-temperature');
				const note = await t.getByTestId('unaligned').innerText();
				expect(note.includes(missing), note);
				const chart = await t.getByRole('img').getAttribute('aria-label');
				const model = await other.locator('#model').getByRole('img', { name: /Global warming/ }).getAttribute('aria-label');
				for (const id of ['temperature-era5', 'temperature-jma']) {
					expect(note.includes(title(id)), note);
					expect(!chart.includes(title(id)) && !model.includes(title(id)), `${id} drawn without its anchor`);
				}
				const had = series['temperature-hadcrut5'];
				const offset = over(had, 1850, 1900);
				const decade = fixed(over(had, last(had) - 9, last(had)) - offset, 2);
				expect(chart.includes(title('temperature-hadcrut5')) && model.includes(title('temperature-hadcrut5')), 'HadCRUT5 missing');
				same(await t.getByTestId('latest').textContent(), fixed(had.get(last(had)) - offset, 2), 'HadCRUT5 alone');
				same(await t.getByTestId('decade').textContent(), decade, 'HadCRUT5 decade');
				same(await other.getByTestId('observed-decade').textContent(), decade, 'HadCRUT5 beside FaIR');
			} else {
				const c = other.getByTestId('indicator-co2');
				const note = await c.getByTestId('missing-headline').innerText();
				expect(note.includes(missing), note);
				expect((await c.getByTestId('headline').count()) === 0, 'a replacement headline was chosen');
				expect((await other.getByTestId('observed-co2').count()) === 0, 'a replacement CO2 mean was chosen');
				expect((await other.getByTestId('co2-outside-years').count()) === 0, 'annual comparisons shown without NOAA');
				const chart = await c.getByRole('img').getAttribute('aria-label');
				for (const id of ['co2-igcc', 'co2-noaa-mauna-loa', 'co2-scripps-mauna-loa']) expect(chart.includes(title(id)), `${id} missing`);
				const model = await other.locator('#model').getByRole('img', { name: /CO₂ concentration/ }).getAttribute('aria-label');
				expect(model.includes(title('co2-igcc')) && !model.includes(title(missing)), model);
			}
		});
	}

	await check('observations-stale', 'a dataset that could not be refreshed is marked', async () => {
		const other = await withManifest((changed) => {
			changed.files.find((f) => f.id === 'glaciers-wgms').check = { state: 'stale', date: '2030-01-07', error: 'unreachable' };
		});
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
