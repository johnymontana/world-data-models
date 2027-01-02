// The degree days page against a separate calculation from the same answers.
// Replay the full Charleston response and the HTTP 429 from validation/degree-days/recorded.
// The other cases use synthetic temperatures (`answer`). No request reaches the service.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SERVICE = 'https://climate-api.open-meteo.com';
export const liveOrigins = [SERVICE];

const MODELS = { MRI_AGCM3_2_S: 'MRI-AGCM3-2-S', HiRAM_SIT_HR: 'HiRAM-SIT-HR', FGOALS_f3_H: 'FGOALS-f3-H', EC_Earth3P_HR: 'EC-Earth3P-HR', CMCC_CM2_VHR4: 'CMCC-CM2-VHR4', NICAM16_8S: 'NICAM16-8S', MPI_ESM1_2_XR: 'MPI-ESM1-2-XR' };
const IDS = Object.keys(MODELS);
const FIRST = IDS.slice(0, 4);
const KEY = 'temperature_2m_mean';
const DAY = 86_400_000;
const PERIODS = [[1995, 2014], [2030, 2049]];

/** A made-up answer to a request: a seasonal cycle, a trend and noise, in tenths of a degree, different for each model and place. */
export function answer(url) {
	const q = new URL(url).searchParams;
	const models = q.get('models').split(',');
	const time = [];
	for (let t = Date.parse(q.get('start_date')); t <= Date.parse(q.get('end_date')); t += DAY) time.push(new Date(t).toISOString().slice(0, 10));
	const daily = { time };
	for (const model of models) {
		let seed = createHash('sha256').update(`${model} ${q.get('latitude')} ${q.get('longitude')}`).digest().readUInt32LE();
		const warming = 0.02 + (seed % 7) / 200;
		daily[models.length === 1 ? KEY : `${KEY}_${model}`] = time.map((_, i) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			const noise = seed / 2 ** 32 - 0.5;
			return Math.round(10 * (14 - 10 * Math.cos((2 * Math.PI * i) / 365.25) + (warming * i) / 365.25 + 9 * noise)) / 10;
		});
	}
	const units = Object.fromEntries(Object.keys(daily).map((key) => [key, key === 'time' ? 'iso8601' : '°C']));
	return { latitude: Number(q.get('latitude')), longitude: Number(q.get('longitude')), generationtime_ms: 1, utc_offset_seconds: 0, timezone: 'GMT', timezone_abbreviation: 'GMT', elevation: 12, daily_units: units, daily };
}

/** Degree days by year for each model of the answers, in whole tenths of a degree; null for a year with a gap. */
function byYear(answers, base) {
	const out = {};
	for (const { url, body } of answers) {
		const models = new URL(url).searchParams.get('models').split(',');
		for (const model of models) {
			const values = body.daily[models.length === 1 ? KEY : `${KEY}_${model}`];
			const years = {};
			body.daily.time.forEach((date, i) => {
				const year = (years[date.slice(0, 4)] ??= { heating: 0, cooling: 0, gap: false });
				if (values[i] === null) year.gap = true;
				const tenths = Math.round(values[i] * 10) - Math.round(base * 10);
				if (tenths < 0) year.heating -= tenths;
				else year.cooling += tenths;
			});
			out[model] = Object.fromEntries(Object.entries(years).map(([y, { gap, heating, cooling }]) => [y, gap ? null : { heating: heating / 10, cooling: cooling / 10 }]));
		}
	}
	return out;
}

/** The six numbers of a model's row in the table. */
const rowOf = (years) =>
	['heating', 'cooling'].flatMap((kind) => {
		const [past, future] = PERIODS.map(([from, to]) => {
			let sum = 0;
			for (let y = from; y <= to; y += 1) {
				if (years[y] === null) return null;
				sum += years[y][kind];
			}
			return sum / 20;
		});
		return [past, future, past === null || future === null ? null : future - past];
	});

export default async ({ appDir, check, expect, open, newContext }) => {
	const recorded = (name) => readFileSync(join(appDir, '..', 'validation', 'degree-days', 'recorded', name), 'utf8');
	const cities = JSON.parse(readFileSync(join(appDir, 'static', 'packs', 'cities', 'cities.json'), 'utf8'));
	const charleston = cities.find((c) => c.name === 'Charleston');

	/** A page in a fresh profile, with the service answered by `reply(url, n)`: a body, or a function of the route. */
	const openPage = async (reply, cityRoute) => {
		const context = await newContext();
		const requests = [];
		const answers = [];
		if (cityRoute) await context.route('**/packs/cities/cities.json', cityRoute);
		context.on('request', (r) => r.url().startsWith(SERVICE) && requests.push(r.url()));
		await context.route(`${SERVICE}/**`, async (route) => {
			const url = route.request().url();
			const body = await reply(url, requests.length);
			if (typeof body === 'function') return body(route);
			answers.push({ url, body });
			await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
		});
		const page = await open('degree-days', { context });
		return { page, requests, answers };
	};
	const waitForCities = (page) => page.getByTestId('city').locator('option').nth(1).waitFor({ state: 'attached' });
	const visit = async (reply = answer) => {
		const opened = await openPage(reply);
		await waitForCities(opened.page);
		return opened;
	};
	const leaveAndReturn = async (page) => {
		const nav = page.getByRole('navigation', { name: 'Pages' });
		// Wait for each navigation so we cannot choose a city on the page about to go.
		for (const name of ['Energy balance', 'Degree days']) {
			await nav.getByRole('link', { name }).click();
			await page.waitForFunction((title) => document.title === title, `${name} · World data models`);
		}
		await waitForCities(page);
	};
	const choose = (page, city = charleston) => page.getByTestId('city').selectOption(String(city.id));
	const get = (page) => page.getByTestId('get').click();
	const state = (page, name) => page.locator(`[data-testid=status][data-state=${name}]`).waitFor({ timeout: 30_000 });
	const number = (text) => (text.trim() === '–' ? null : Number(text.trim().replace('−', '-').replace('+', '')));

	let compared = 0;
	/** The page shows whole numbers: half a unit away at most. An exact half may go either way. */
	const same = (got, want, what) => {
		compared += 1;
		expect(want === null ? got === null : got !== null && Math.abs(got - want) <= 0.5 + 1e-6, `${what}: page ${got}, separate calculation ${want}`);
	};
	const cells = (rows) => rows.evaluateAll((all) => all.map((r) => [...r.children].map((c) => c.textContent)));
	/** Compare every number in the table and in the charts' data tables. */
	const showsAnswers = async (page, answers, base, models) => {
		const years = byYear(answers, base);
		const rows = await cells(page.getByTestId('table').locator('tbody tr'));
		expect(rows.map(([name]) => name).join() === models.map((id) => MODELS[id]).join(), `models shown: ${rows.map(([name]) => name)}`);
		const want = models.map((id) => rowOf(years[id]));
		rows.forEach(([name, ...values], i) => {
			expect(values.length === 6, `${name} has ${values.length} numbers`);
			values.forEach((v, c) => same(number(v), want[i][c], `${name}, column ${c + 1}`));
		});
		const foot = await cells(page.getByTestId('table').locator('tfoot tr'));
		const columns = Array.from({ length: 6 }, (_, c) => want.map((row) => row[c]).filter((v) => v !== null).sort((a, b) => a - b));
		const spread = columns.some((c) => c.length > 1);
		expect(foot.length === (spread ? 3 : 0), `${foot.length} rows of spread`);
		if (spread) {
			const middle = (s) => (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2);
			[(s) => s[0], middle, (s) => s.at(-1)].forEach((pick, r) => {
				const [name, ...values] = foot[r];
				expect(values.length === 6, `${name} has ${values.length} cells`);
				values.forEach((v, c) => same(number(v), columns[c].length > 1 ? pick(columns[c]) : null, `${name}, column ${c + 1}`));
			});
		}
		for (const [kind, title, change] of [['heating', 'Heating degree days', 2], ['cooling', 'Cooling degree days', 5]]) {
			const chart = page.locator('figure').filter({ hasText: title });
			const label = await chart.getByRole('img').getAttribute('aria-label');
			if (columns[change].length > 1) {
				expect(label.includes(`the mean changes by ${foot[0][change + 1]} to ${foot[2][change + 1]} °C days`), `description: ${label}`);
			} else {
				expect(!label.includes('the mean changes by'), `description without a spread: ${label}`);
			}
			if ((await chart.locator('tbody').count()) === 0) await chart.locator('summary').click();
			await chart.locator('tbody tr').nth(54).waitFor();
			const data = await cells(chart.locator('tbody tr'));
			expect(data.length === 55 && data[0][0] === '1995' && data[54][0] === '2049', `${title}: ${data.length} years`);
			for (const [year, ...values] of data) {
				expect(values.length === models.length, `${title} ${year}: ${values.length} models`);
				values.forEach((v, i) => same(number(v), years[models[i]][year]?.[kind] ?? null, `${title}, ${models[i]} ${year}`));
			}
		}
	};

	await check('degree-days-recorded', 'every table and chart value agrees with the recorded 55 years for Charleston', async () => {
		const raw = recorded('charleston-1995-2049.json');
		const { page, requests } = await visit(() => (route) => route.fulfill({
			contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: raw
		}));
		await choose(page);
		await page.getByTestId('base').fill('18');
		const received = '2027-01-02T00:01:02.345Z';
		await page.clock.setFixedTime(new Date(received));
		await get(page);
		await state(page, 'ready');
		const expected = new URLSearchParams({
			latitude: '32.79', longitude: '-79.99', start_date: '1995-01-01', end_date: '2049-12-31',
			models: FIRST.join(), daily: KEY
		});
		expect(requests.length === 1 && requests[0] === `${SERVICE}/v1/climate?${expected}`, `recording does not match ${requests}`);
		compared = 0;
		await showsAnswers(page, [{ url: requests[0], body: JSON.parse(raw) }], 18, FIRST);
		expect(compared === 4 * 6 + 3 * 6 + 2 * 55 * 4, `${compared} numbers compared`);
		// Edits to the unsent form must not relabel the displayed response.
		await page.getByTestId('latitude').fill('12');
		await page.getByTestId('model-NICAM16_8S').check();
		const panel = page.getByTestId('lineage');
		await panel.locator('summary').press('Enter');
		await panel.locator('time').first().waitFor();
		const text = await panel.innerText();
		const series = JSON.parse(raw).daily.time;
		expect(await panel.getByRole('link', { name: 'Open-Meteo documentation' }).getAttribute('href') === 'https://open-meteo.com/en/docs/climate-api', text);
		for (const expected of [charleston.name, '32.79° north', '-79.99° east', series[0], series.at(-1), 'CC BY 4.0 · read from a service for non-commercial use only',
			'This tab sums', '18 °C', '1995–2014', '2030–2049', 'validation/degree-days/', 'xclim']) expect(text.includes(expected), `missing ${expected}: ${text}`);
		const replies = await panel.locator('li').evaluateAll((rows) => rows.map((row) => [row.innerText, row.querySelector('time').dateTime]));
		expect(replies.length === FIRST.length, text);
		for (const [i, id] of FIRST.entries()) expect(replies[i][0].startsWith(MODELS[id]) && replies[i][1] === received, text);
		expect(requests.length === 1 && !(await panel.getByTestId('run-id').count()), 'opening the live source requested data or displayed a run');
		await page.close();
		return `${compared} numbers`;
	});

	const main = await visit();

	await check('degree-days-asks-first', 'nothing is sent while the form is filled in, nor on Enter; the button names the service and sends one request', async () => {
		const { page, requests } = main;
		await choose(page);
		expect((await page.getByTestId('latitude').inputValue()) === charleston.latitude.toFixed(2), 'the city does not fill in its latitude');
		expect((await page.getByTestId('longitude').inputValue()) === charleston.longitude.toFixed(2), 'the city does not fill in its longitude');
		await page.getByTestId('latitude').press('Enter');
		await page.getByTestId('model-NICAM16_8S').check();
		await page.getByTestId('model-NICAM16_8S').uncheck();
		await page.getByTestId('base').fill('20');
		await page.getByTestId('base').fill('18');
		await page.waitForTimeout(300);
		expect(requests.length === 0, `sent before the button: ${requests}`);
		expect((await page.getByTestId('results').count()) === 0, 'there are results before any request');
		expect(/Open-Meteo/.test(await page.getByTestId('get').textContent()), 'the button does not name the service');
		const notice = await page.getByTestId('what-is-sent').textContent();
		expect(notice.includes('climate-api.open-meteo.com') && notice.replace(/\s+/g, ' ').includes('about 574 of the 600 calls'), `notice: ${notice}`);
		await get(page);
		await state(page, 'ready');
		expect(requests.length === 1, `${requests.length} requests`);
		const sent = Object.fromEntries(new URL(requests[0]).searchParams);
		const want = { latitude: '32.79', longitude: '-79.99', start_date: '1995-01-01', end_date: '2049-12-31', models: FIRST.join(), daily: KEY };
		expect(JSON.stringify(sent) === JSON.stringify(want), JSON.stringify(sent));
	});

	await check('degree-days-numbers', 'every number in the table and in the charts’ data tables equals a separate calculation from the answer', async () => {
		compared = 0;
		await showsAnswers(main.page, main.answers, 18, FIRST);
		expect(compared === 4 * 6 + 3 * 6 + 2 * 55 * 4, `${compared} numbers compared`);
		return `${compared} numbers`;
	});

	await check('degree-days-base', 'another base temperature gives its own numbers and sends nothing; one that is no number gives a message', async () => {
		const { page, requests, answers } = main;
		for (const base of [15.5, 22, -10, 40]) {
			await page.getByTestId('base').fill(String(base));
			await showsAnswers(page, answers, base, FIRST);
		}
		for (const wrong of ['', '41', '-10.5']) {
			await page.getByTestId('base').fill(wrong);
			await page.getByTestId('base-error').waitFor();
			expect((await page.getByTestId('results').count()) === 0, `numbers are shown for the base “${wrong}”`);
		}
		await page.getByTestId('base').fill('18');
		await showsAnswers(page, answers, 18, FIRST);
		expect(requests.length === 1, `${requests.length} requests after changing the base`);
	});

	await check('degree-days-memory', 'an answer is kept: the same place sends nothing, also after leaving the page; more models wait for the service’s limit and are asked for alone', async () => {
		const { page, requests, answers } = main;
		await leaveAndReturn(page);
		await choose(page);
		expect(/nothing will be sent/.test(await page.getByTestId('what-is-sent').textContent()), 'the page does not say that it holds the answer');
		await get(page);
		await state(page, 'ready');
		expect(requests.length === 1, `${requests.length} requests for an answer in memory`);

		for (const id of IDS.slice(4)) await page.getByTestId(`model-${id}`).check();
		// The clock stands still from here, so the minute of the first request is not over.
		const now = await page.evaluate(() => Date.now());
		await page.clock.setFixedTime(now);
		await get(page);
		await page.locator('[data-testid=failure][data-problem=paced]').waitFor();
		expect(requests.length === 1, 'a request went out above the limit');
		await showsAnswers(page, answers, 18, FIRST);
		await page.clock.setFixedTime(now + 61_000);
		await page.getByTestId('retry').click();
		await state(page, 'ready');
		expect(requests.length === 2 && new URL(requests[1]).searchParams.get('models') === IDS.slice(4).join(), `asked for ${requests[1]}`);
		await showsAnswers(page, answers, 18, IDS);
		return 'seven models from two requests';
	});

	await check('degree-days-labels', 'the service and its data carry the licence label; the models and the limits of the numbers are named', async () => {
		const { page } = main;
		const source = await page.getByTestId('source').textContent();
		expect(source.includes('CC BY 4.0 · read from a service for non-commercial use only'), `source: ${source}`);
		for (const name of Object.values(MODELS)) expect(source.includes(name), `${name} is not named with the results`);
		const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
		const where = (await page.getByTestId('where').innerText()).replace(/\s+/g, ' ');
		expect(where.includes('shifted from the mean height of that cell to 12 m, the height of the point itself'), `height: ${where}`);
		expect(text.includes('ERA5-Land cell is sea') && text.includes('ERA5 for both the grid cell and the adjustment'), 'the sea grid and adjustment are not explained');
		for (const said of ['Not energy use.', 'Coarser than a city.', 'Shifted to the height of the point.', '6.5 °C per km', 'Models, unweighted.', 'as close to RCP8.5 as possible']) expect(text.includes(said), `missing: ${said}`);
	});

	await check('degree-days-in-flight', 'an answer that arrives after leaving and returning updates the notice and is used without another request', async () => {
		const release = Promise.withResolvers();
		const { page, requests, answers } = await visit(async (url) => {
			await release.promise;
			return answer(url);
		});
		const notice = page.getByTestId('what-is-sent');
		try {
			await choose(page);
			await Promise.all([page.waitForRequest(`${SERVICE}/**`), get(page)]);
			await state(page, 'loading');
			await leaveAndReturn(page);
			await choose(page);
			expect(!(await notice.innerText()).includes('nothing will be sent'), 'the answer is not in memory yet');
		} finally {
			release.resolve();
		}
		await notice.filter({ hasText: 'nothing will be sent' }).waitFor();
		expect(!/calls/.test(await notice.innerText()), 'the notice still counts calls for the cached answer');
		expect((await page.getByTestId('get').innerText()).includes('memory'), 'the button does not offer the cached answer');
		await get(page);
		await state(page, 'ready');
		expect(requests.length === 1, `${requests.length} requests after returning`);
		await showsAnswers(page, answers, 18, FIRST);
		await page.close();
	});

	for (const [id, response] of [['changed', { json: cities.slice(1) }], ['404', { status: 404 }]]) {
		await check(`degree-days-cities-${id}`, `a failed city list (${id}) is explained and coordinates still give the numbers`, async () => {
			let served = false;
			const { page, requests, answers } = await openPage(answer, (route) => {
				served = true;
				return route.fulfill(response);
			});
			await page.getByText('The list of cities could not be loaded; coordinates work without it.').waitFor();
			expect(served && (await page.getByTestId('city').isDisabled()), 'the failed city list was not requested or is still enabled');
			await page.getByTestId('latitude').fill('50.12');
			await page.getByTestId('longitude').fill('-3.45');
			await get(page);
			await state(page, 'ready');
			expect(requests.length === 1, `${requests.length} requests for coordinates`);
			const sent = new URL(requests[0]).searchParams;
			expect(sent.get('latitude') === '50.12' && sent.get('longitude') === '-3.45', `sent: ${sent}`);
			await showsAnswers(page, answers, 18, FIRST);
			await page.close();
		});
	}

	await check('degree-days-gap', 'a missing day leaves out its year and period for one model, keeping the spread in each column with two or more values', async () => {
		const gappy = (url) => {
			const body = answer(url);
			body.daily[`${KEY}_HiRAM_SIT_HR`][body.daily.time.indexOf('2040-02-29')] = null;
			return body;
		};
		const { page, answers } = await visit(gappy);
		await choose(page);
		await get(page);
		await state(page, 'ready');
		const gaps = (await page.getByTestId('gaps').innerText()).replace(/\s+/g, ' ');
		expect(gaps.includes('HiRAM-SIT-HR: 2040 (1 day missing)') && !gaps.includes('MRI'), `message: ${gaps}`);
		await showsAnswers(page, answers, 18, FIRST);
		const row = (await cells(page.locator('[data-testid=table] tr[data-model=HiRAM_SIT_HR]')))[0].slice(1);
		expect(row.map((v) => (v === '–' ? 'none' : 'number')).join() === 'number,none,none,number,none,none', `row: ${row}`);
		// Keep just one complete model and the one with a gap. Only the two past columns still have a spread.
		for (const id of FIRST.slice(2)) await page.getByTestId(`model-${id}`).uncheck();
		await get(page);
		await state(page, 'ready');
		await page.getByTestId('results').getByText('A dash in the last three rows means fewer than two models have a value in that column.').waitFor();
		await showsAnswers(page, answers, 18, FIRST.slice(0, 2));
		return gaps;
	});

	await check('degree-days-empty', 'a place without any data shows no number', async () => {
		const { page } = await visit((url) => {
			const body = answer(url);
			for (const key of Object.keys(body.daily)) if (key !== 'time') body.daily[key].fill(null);
			return body;
		});
		await choose(page);
		await get(page);
		await state(page, 'ready');
		expect(/MRI-AGCM3-2-S: 55 years between 1995 and 2049/.test(await page.getByTestId('gaps').innerText()), 'the gaps are not named');
		const all = (await cells(page.getByTestId('table').locator('tbody tr'))).flatMap((r) => r.slice(1));
		expect(all.length === 24 && all.every((v) => v === '–'), `numbers: ${all}`);
		expect((await page.getByTestId('table').locator('tfoot tr').count()) === 0, 'spread rows are shown with no data');
	});

	const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After' };
	const malformed = (url) => {
		const body = answer(url);
		body.daily[`${KEY}_FGOALS_f3_H`].pop();
		return body;
	};
	for (const [id, what, problem, reply, said] of [
		['limit', 'HTTP 429', 'limited', (route) => route.fulfill({ status: 429, contentType: 'application/json', headers: { ...cors, 'retry-after': '51224' }, body: recorded('rate-limit-429.json') }), ['HTTP 429', 'Daily API request limit exceeded', 'tomorrow”. It asks to wait 15 hours.']],
		['network', 'a network failure', 'unreachable', (route) => route.abort('failed'), ['no answer came back']],
		['malformed', 'a malformed answer', 'malformed', (route) => route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(malformed(route.request().url())) }), ['FGOALS_f3_H does not have one value per day']],
		['html', 'a page in place of data', 'malformed', (route) => route.fulfill({ contentType: 'text/html', headers: cors, body: '<h1>Hello</h1>' }), ['it is not JSON']]
	]) {
		await check(`degree-days-${id}`, `${what} is announced and shows no number, is not retried by itself, and a press on “Try again” gets the data`, async () => {
			const { page, requests, answers } = await visit((url, n) => (n === 1 ? reply : answer(url)));
			await choose(page);
			await get(page);
			await page.locator(`[data-testid=failure][data-problem=${problem}]`).waitFor();
			const text = (await page.getByRole('alert').innerText()).replace(/\s+/g, ' ');
			for (const words of [...said, 'no numbers to show']) expect(text.includes(words), `message: ${text}`);
			expect((await page.getByTestId('retry').innerText()).includes('Open-Meteo'), 'retry does not name the service');
			expect((await page.getByTestId('results').count()) === 0 && (await page.locator('main table, main figure').count()) === 0, 'numbers are shown');
			await page.waitForTimeout(1500);
			expect(requests.length === 1, `${requests.length} requests without a press`);
			// A malformed answer did cost calls, so the next minute has to come first.
			if (problem === 'malformed') await page.clock.setFixedTime(Date.now() + 61_000);
			await page.getByTestId('retry').click();
			await state(page, 'ready');
			expect(requests.length === 2 && (await page.getByRole('alert').count()) === 0, 'the second try did not replace the message');
			await showsAnswers(page, answers, 18, FIRST);
			return text;
		});
	}

	await check('degree-days-failure-clears', 'a failure for a second place takes away the numbers of the first', async () => {
		const { page } = await visit((url, n) => (n === 1 ? answer(url) : (route) => route.abort('failed')));
		await choose(page);
		await get(page);
		await state(page, 'ready');
		await page.clock.setFixedTime(Date.now() + 61_000);
		await choose(page, cities.find((c) => c.name === 'Cairo'));
		await get(page);
		await page.locator('[data-testid=failure][data-problem=unreachable]').waitFor();
		expect((await page.getByTestId('results').count()) === 0, 'the first place is still shown');
	});

	await check('degree-days-retry', 'retry names the service only for a new request, follows the current choice and keeps focus on the form', async () => {
		const { page, requests, answers } = await visit((url, n) => (n === 2 ? (route) => route.abort('failed') : answer(url)));
		const named = (name) => cities.find((c) => c.name === name);
		const retry = page.getByTestId('retry');
		const pressRetry = async () => {
			await retry.focus();
			await page.keyboard.press('Enter');
		};
		const focused = () => page.evaluate(() => document.activeElement?.dataset.testid ?? document.activeElement?.tagName);
		await choose(page);
		await get(page);
		await state(page, 'ready');
		const now = await page.evaluate(() => Date.now());
		await page.clock.setFixedTime(now);
		await choose(page, named('Cairo'));
		await get(page);
		await page.locator('[data-testid=failure][data-problem=paced]').waitFor();
		expect(/Open-Meteo/.test(await retry.textContent()), `the button reads “${await retry.textContent()}”`);
		expect((await retry.getAttribute('aria-describedby')) === 'what-is-sent', 'the button does not point to what is sent');

		await choose(page);
		const cached = await retry.innerText();
		expect(cached.includes('memory') && !cached.includes('Open-Meteo'), `cached retry: ${cached}`);
		expect((await retry.getAttribute('aria-describedby')) === 'what-is-sent', 'the cached retry does not point to the notice');
		await pressRetry();
		await state(page, 'ready');
		expect(requests.length === 1, 'retry sent a request for a place in memory');
		expect((await focused()) === 'get', `after a cached answer the focus is on ${await focused()}`);

		await choose(page, named('Cairo'));
		await get(page);
		await page.locator('[data-testid=failure][data-problem=paced]').waitFor();
		// Cairo was never sent, and the form has moved on from it.
		await choose(page, named('Lagos'));
		expect(/Open-Meteo/.test(await retry.textContent()), `the button reads “${await retry.textContent()}”`);
		await page.clock.setFixedTime(now + 61_000);
		await pressRetry();
		await page.locator('[data-testid=failure][data-problem=unreachable]').waitFor();
		expect((await focused()) === 'get', `after a second failure the focus is on ${await focused()}`);
		await pressRetry();
		await state(page, 'ready');
		expect((await focused()) === 'get', `after an answer the focus is on ${await focused()}`);
		const sent = requests.slice(1).map((url) => new URL(url).searchParams.get('latitude'));
		expect(sent.length === 2 && sent.every((latitude) => Number(latitude) === Number(named('Lagos').latitude.toFixed(2))), `latitudes sent: ${sent}`);
		expect((await page.locator('#results').textContent()).startsWith('Lagos, Nigeria'), `heading: ${await page.locator('#results').textContent()}`);
		await showsAnswers(page, answers.slice(-1), 18, FIRST);
	});

	await check('degree-days-invalid', 'impossible coordinates, no model and all seven at once are explained, and nothing is sent', async () => {
		const { page, requests } = await visit();
		const refused = async (words) => {
			await get(page);
			const alert = page.locator('[data-testid=failure][data-problem=invalid]').filter({ hasText: words });
			await alert.waitFor({ timeout: 5_000 });
		};
		await refused('latitude');
		await page.getByTestId('latitude').fill('90.5');
		await page.getByTestId('longitude').fill('10');
		await refused('latitude');
		await page.getByTestId('latitude').fill('50');
		await page.getByTestId('longitude').fill('-181');
		await refused('longitude');
		await page.getByTestId('longitude').fill('10');
		for (const id of IDS) await page.getByTestId(`model-${id}`).check();
		await refused('Choose fewer models');
		for (const id of IDS) await page.getByTestId(`model-${id}`).uncheck();
		const notice = await page.getByTestId('what-is-sent').innerText();
		expect(/choose at least one climate model/i.test(notice) && !/\d|calls?/i.test(notice), `notice: ${notice}`);
		await refused('choose at least one');
		expect(requests.length === 0, `sent: ${requests}`);
	});

	await check('degree-days-keyboard', 'from choosing a city to reading the data table by keyboard alone; charts have a description', async () => {
		const { page, requests, answers } = await visit();
		const focused = () => page.evaluate(() => document.activeElement?.dataset.testid ?? document.activeElement?.textContent.trim());
		const tabTo = async (name) => {
			for (let i = 0; i < 40; i += 1) {
				await page.keyboard.press('Tab');
				if ((await focused()) === name) return;
			}
			throw new Error(`Tab does not reach ${name}`);
		};
		await tabTo('city');
		await page.keyboard.type('Lag');
		await page.keyboard.press('Tab');
		if ((await page.getByTestId('latitude').inputValue()) === '') throw new Error('typing in the list chose nothing');
		await tabTo('get');
		await page.keyboard.press('Enter');
		await state(page, 'ready');
		expect((await focused()) === 'get', `focus went to ${await focused()}`);
		await tabTo('base');
		await page.keyboard.press('ArrowUp');
		expect((await page.getByTestId('base').inputValue()) === '18.5', 'the arrow key does not change the base');
		await tabTo('Data table');
		await page.keyboard.press('Enter');
		await page.getByRole('region', { name: 'Heating degree days: data' }).waitFor();
		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Heating degree days: data'), 'the open table cannot be reached to scroll it');
		await showsAnswers(page, answers, 18.5, FIRST);
		for (const title of ['Heating degree days', 'Cooling degree days']) {
			const label = await page.locator('figure').filter({ hasText: title }).getByRole('img').getAttribute('aria-label');
			expect(label.includes('MRI-AGCM3-2-S') && /the mean changes by [+−]?\d+ to [+−]?\d+ °C days/.test(label), `description: ${label}`);
		}
		expect(requests.length === 1, `${requests.length} requests`);
	});
};
