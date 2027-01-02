import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { callsFor, CLIMATE_MODELS, OpenMeteoError, OpenMeteoReader, parseAnswer, requestUrl, type DailyRequest } from './open-meteo';

/** Real answers of the service; validation/degree-days/README.md says what was asked. */
const recorded = (name: string) => readFileSync(join(process.cwd(), '../validation/degree-days/recorded', name), 'utf8');
const TWO: DailyRequest = { latitude: 51.5, longitude: -0.1, variable: 'temperature_2m_mean', models: ['MRI_AGCM3_2_S', 'CMCC_CM2_VHR4'], from: '2040-01-01', to: '2040-01-03' };
const YEAR: DailyRequest = { ...TWO, models: ['MRI_AGCM3_2_S'], to: '2040-12-31' };

/** An answer in the service's form, with one value everywhere. */
function answerTo(url: string, value: number | null = 10) {
	const q = new URL(url).searchParams;
	const models = q.get('models')!.split(',');
	const time: string[] = [];
	for (let t = Date.parse(q.get('start_date')!); t <= Date.parse(q.get('end_date')!); t += 86_400_000) time.push(new Date(t).toISOString().slice(0, 10));
	const keys = models.map((m) => (models.length === 1 ? q.get('daily')! : `${q.get('daily')}_${m}`));
	return JSON.stringify({
		latitude: 51.5, longitude: 0, elevation: 1,
		daily_units: Object.fromEntries(keys.map((k) => [k, '°C'])),
		daily: { time, ...Object.fromEntries(keys.map((k) => [k, time.map(() => value)])) }
	});
}
const serving = () => vi.fn(async (url: string | URL | Request) => new Response(answerTo(String(url))));
const problem = async (promise: Promise<unknown>) => {
	const err = await promise.then(() => null, (e: unknown) => e);
	expect(err).toBeInstanceOf(OpenMeteoError);
	return err as OpenMeteoError;
};

describe('a recorded answer', () => {
	test('Charleston: all daily values of the four models from 1995 through 2049', () => {
		const raw = recorded('charleston-1995-2049.json');
		const { daily } = JSON.parse(raw);
		const request: DailyRequest = {
			...TWO, latitude: 32.79, longitude: -79.99, from: '1995-01-01', to: '2049-12-31',
			models: ['MRI_AGCM3_2_S', 'HiRAM_SIT_HR', 'FGOALS_f3_H', 'EC_Earth3P_HR']
		};
		const series = parseAnswer(raw, request, new Date(0));
		expect(series.models.map((m) => m.id)).toEqual(request.models);
		expect(series.time).toHaveLength(20_089);
		// tolerance degree-days/recorded-answers: 0
		expect(series.time).toEqual(daily.time);
		for (const { id, values } of series.models) {
			// tolerance degree-days/recorded-answers: 0
			expect([...values]).toEqual(daily[`temperature_2m_mean_${id}`]);
		}
	});

	test('several models: values, grid cell and days', () => {
		const series = parseAnswer(recorded('london-two-models.json'), TWO, new Date(0));
		// tolerance degree-days/recorded-answers: 0
		expect(series.cell).toEqual({ latitude: 51.5, longitude: -0.099990845 });
		// The height of the point asked for, not of the cell.
		// tolerance degree-days/recorded-answers: 0
		expect(series.elevation).toBe(12);
		// tolerance degree-days/recorded-answers: 0
		expect(series.time).toEqual(['2040-01-01', '2040-01-02', '2040-01-03']);
		// tolerance degree-days/recorded-answers: 0
		expect(series.models.map((m) => [m.id, ...m.values])).toEqual([['MRI_AGCM3_2_S', 8.6, 8.5, 7.8], ['CMCC_CM2_VHR4', 3.8, 8.8, 11.4]]);
	});

	test('one model, whose name the service leaves out: a whole leap year', () => {
		const series = parseAnswer(recorded('london-2040.json'), YEAR, new Date(0));
		expect(series.time).toHaveLength(366);
		expect(series.models[0]!.values.every(Number.isFinite)).toBe(true);
	});

	test('a request costs what the service’s own header said', () => {
		expect(callsFor(TWO)).toBe(1);
		expect(callsFor(YEAR)).toBeCloseTo(2.6142857, 6);
		// The example in the documentation: seven models, 1950 to 2050.
		expect(callsFor({ models: CLIMATE_MODELS.map((m) => m.id), from: '1950-01-01', to: '2050-12-31' })).toBeCloseTo(1844.5, 1);
	});
});

describe('a malformed answer is refused', () => {
	const change = (edit: (answer: any) => void) => {
		const answer = JSON.parse(recorded('london-two-models.json'));
		edit(answer);
		return JSON.stringify(answer);
	};
	const KEY = 'temperature_2m_mean_MRI_AGCM3_2_S';
	test.each([
		['not JSON', '<!doctype html>', 'not JSON'],
		['null', 'null', 'the answer is missing'],
		['no daily data', change((a) => delete a.daily), 'the daily data is missing'],
		['no units', change((a) => delete a.daily_units), 'units is missing'],
		['no elevation', change((a) => delete a.elevation), 'elevation'],
		['a model missing', change((a) => delete a.daily[KEY]), 'MRI_AGCM3_2_S does not have one value per day'],
		['a value short', change((a) => a.daily[KEY].pop()), 'one value per day'],
		['a day short', change((a) => a.daily.time.pop()), 'days'],
		['other days', change((a) => (a.daily.time[1] = '2041-01-02')), 'days'],
		['another unit', change((a) => (a.daily_units[KEY] = '°F')), 'unit'],
		['a text for a number', change((a) => (a.daily[KEY][1] = '8.5')), 'on 2040-01-02 is not a number']
	])('%s', (_, text, message) => {
		expect(() => parseAnswer(text, TWO, new Date(0))).toThrow(message);
	});

	test('but a null is a missing value', () => {
		expect(Array.from(parseAnswer(change((a) => (a.daily[KEY][1] = null)), TWO, new Date(0)).models[0]!.values)).toEqual([8.6, NaN, 7.8]);
	});
});

describe('the reader', () => {
	test('asks once, keeps the answer, and then asks only for models it does not hold', async () => {
		const fetch = serving();
		const reader = new OpenMeteoReader({ fetch });
		expect(reader.missing(TWO)).toEqual(TWO.models);
		await reader.daily(TWO);
		await reader.daily({ ...TWO, models: ['CMCC_CM2_VHR4'] });
		expect(fetch).toHaveBeenCalledTimes(1);
		const all = await reader.daily({ ...TWO, models: ['HiRAM_SIT_HR', ...TWO.models] });
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(new URL(String(fetch.mock.calls[1]![0])).searchParams.get('models')).toBe('HiRAM_SIT_HR');
		expect(all.models.map((m) => m.id)).toEqual(['HiRAM_SIT_HR', 'MRI_AGCM3_2_S', 'CMCC_CM2_VHR4']);
	});

	test('two calls at once share one request', async () => {
		const fetch = serving();
		const reader = new OpenMeteoReader({ fetch });
		await Promise.all([reader.daily(TWO), reader.daily(TWO)]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	test('a page opened during a request learns when all its models are in memory', async () => {
		const reader = new OpenMeteoReader({ fetch: serving() });
		const pending = reader.daily(TWO);
		const seen: { revision: number; missing: string[] }[] = [];
		const stop = reader.revision.subscribe((revision) => seen.push({ revision, missing: reader.missing(TWO) }));
		await pending;
		await reader.daily(TWO); // Reusing the answer leaves the revision alone.
		stop();
		expect(seen).toEqual([{ revision: 0, missing: TWO.models }, { revision: 1, missing: [] }]);
	});

	test('sends coordinates rounded to two decimals, and nothing that names the page', async () => {
		const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => new Response(answerTo(String(url))));
		await new OpenMeteoReader({ fetch }).daily({ ...TWO, latitude: 32.776566, longitude: -0.001 });
		expect(requestUrl({ ...TWO, latitude: 32.776566, longitude: -0.001 })).toContain('latitude=32.78&longitude=0&');
		expect(String(fetch.mock.calls[0]![0])).toContain('latitude=32.78&longitude=0&');
		expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
	});

	test.each([
		[{ latitude: 90.1 }, 'latitude'],
		[{ latitude: NaN }, 'latitude'],
		[{ longitude: -181 }, 'longitude'],
		[{ models: [] }, 'model'],
		[{ from: '1949-12-31' }, 'days'],
		[{ to: '2051-01-01' }, 'days'],
		[{ from: '2040-01-04' }, 'days'],
		[{ from: 'yesterday' }, 'days']
	] as [Partial<DailyRequest>, string][])('sends nothing for %j', async (wrong, message) => {
		const fetch = serving();
		const err = await problem(new OpenMeteoReader({ fetch }).daily({ ...TWO, ...wrong }));
		expect([err.problem, fetch.mock.calls.length]).toEqual(['invalid', 0]);
		expect(err.message).toContain(message);
	});

	test('an HTTP 429 says what the service said and when to come back; it is not retried or remembered', async () => {
		let limited = true;
		const fetch = vi.fn(async (url: string | URL | Request) =>
			limited ? new Response(recorded('rate-limit-429.json'), { status: 429, headers: { 'retry-after': '51224' } }) : new Response(answerTo(String(url)))
		);
		const reader = new OpenMeteoReader({ fetch });
		const err = await problem(reader.daily(TWO));
		// tolerance degree-days/recorded-answers: 0
		expect([err.problem, err.retryAfterSeconds, fetch.mock.calls.length]).toEqual(['limited', 51224, 1]);
		expect(err.message).toContain('Daily API request limit exceeded');
		limited = false;
		await reader.daily(TWO);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	test('other failures: a refusal with its reason, no answer, a timeout, and an error page', async () => {
		const failing = (fetch: typeof globalThis.fetch, timeoutMs?: number) => problem(new OpenMeteoReader({ fetch, timeoutMs }).daily(TWO));
		const refused = await failing(async () => new Response(recorded('out-of-range-400.json'), { status: 400 }));
		// tolerance degree-days/recorded-answers: 0
		expect(refused.problem).toBe('refused');
		expect(refused.message).toContain('HTTP 400): “Latitude must be in range of -90 to 90°. Given: 99.0”');
		expect((await failing(async () => new Response('<h1>Bad gateway</h1>', { status: 502 }))).message).toContain('HTTP 502)');
		expect((await failing(async () => Promise.reject(new TypeError('Failed to fetch')))).problem).toBe('unreachable');
		const slow = await failing((_, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))), 20);
		expect([slow.problem, slow.message]).toEqual(['unreachable', 'it did not answer within 0.02 seconds']);
		expect((await failing(async () => new Response('{}'))).problem).toBe('malformed');
	});

	test('a request that brought no data is not counted, so it can be tried again at once', async () => {
		const answers = [() => Promise.reject(new TypeError('Failed to fetch')), async () => new Response('', { status: 429 })];
		const fetch = vi.fn(async (url: string | URL | Request) => answers.shift()?.() ?? new Response(answerTo(String(url))));
		const reader = new OpenMeteoReader({ fetch, now: () => 0 });
		const big = { ...TWO, models: CLIMATE_MODELS.slice(0, 4).map((m) => m.id), from: '1995-01-01', to: '2049-12-31' };
		expect((await problem(reader.daily(big))).problem).toBe('unreachable');
		expect((await problem(reader.daily(big))).problem).toBe('limited');
		await reader.daily(big);
		expect((await problem(reader.daily({ ...big, latitude: 0 }))).problem).toBe('paced');
	});

	test('stays under the limits itself, and says how long to wait', async () => {
		let now = 1_000_000;
		const fetch = serving();
		const reader = new OpenMeteoReader({ fetch, now: () => now });
		const ids = CLIMATE_MODELS.map((m) => m.id);
		const long = { ...TWO, from: '1995-01-01', to: '2049-12-31' };
		expect((await problem(reader.daily({ ...long, models: ids }))).problem).toBe('invalid');
		await reader.daily({ ...long, models: ids.slice(0, 4) });
		now += 20_000;
		const paced = await problem(reader.daily({ ...long, models: ids.slice(4) }));
		expect([paced.problem, paced.retryAfterSeconds, fetch.mock.calls.length]).toEqual(['paced', 40, 1]);
		now += 40_000;
		await reader.daily({ ...long, models: ids.slice(4) });
		expect(fetch).toHaveBeenCalledTimes(2);

		// 574 and 430 calls so far, and 574 for each place: the seventh would pass 5,000 within the hour.
		const at = (latitude: number) => reader.daily({ ...long, latitude, models: ids.slice(0, 4) });
		for (let i = 1; i <= 6; i += 1) {
			now += 60_000;
			await at(i);
		}
		now += 60_000;
		const hourly = await problem(at(7));
		expect([hourly.problem, hourly.message.includes('5000 calls an hour')]).toEqual(['paced', true]);
		now += hourly.retryAfterSeconds! * 1000;
		await at(7);
		expect(fetch).toHaveBeenCalledTimes(9);
	});
});
