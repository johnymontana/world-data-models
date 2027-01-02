// Daily series at one point from the Open-Meteo climate API, read live: the
// seven high-resolution CMIP6 models it offers. The service's source code shows
// that it uses the 10 km ERA5-Land grid and adjusts temperatures to ERA5-Land.
// Where the ERA5-Land cell is sea, it uses ERA5 (about 25 km) for both the cell
// and the adjustment. It then shifts temperature to the height of the point
// asked for (`DailySeries.elevation`).
//
// Documentation, read 2027-01-01: https://open-meteo.com/en/docs/climate-api.
// What was learnt beyond it is in docs/features/degree-days.md.
//
// The reader never retries and never sends anything by itself: each call of
// `daily` sends at most one request, and none for what it already holds.

import type { LicenceEntry } from '../packs/licence';
import { writable, type Readable } from '../session/store';

const ENDPOINT = 'https://climate-api.open-meteo.com/v1/climate';

/** The service and its data, for the label and the credit that its terms ask for. */
export const OPEN_METEO = {
	name: 'Open-Meteo',
	host: new URL(ENDPOINT).host,
	documentation: 'https://open-meteo.com/en/docs/climate-api',
	terms: 'https://open-meteo.com/en/terms',
	/** The data is CC BY 4.0; the free service is for non-commercial use only. Pass this to LicenceLabel. */
	licence: { licence: 'CC-BY-4.0', service_terms: 'non-commercial' } satisfies LicenceEntry
} as const;

/** What the free service allows one address, in its own unit of calls; see `callsFor`. */
export const LIMITS = [
	{ calls: 600, seconds: 60, per: 'a minute' },
	{ calls: 5_000, seconds: 3_600, per: 'an hour' },
	{ calls: 10_000, seconds: 86_400, per: 'a day' }
] as const;

/** The models, finest grid first. `gridKm` is the model's own grid, as the documentation gives it. */
export const CLIMATE_MODELS = [
	{ id: 'MRI_AGCM3_2_S', name: 'MRI-AGCM3-2-S', from: 'Meteorological Research Institute, Japan', gridKm: 20 },
	{ id: 'HiRAM_SIT_HR', name: 'HiRAM-SIT-HR', from: 'Academia Sinica, Taiwan', gridKm: 25 },
	{ id: 'FGOALS_f3_H', name: 'FGOALS-f3-H', from: 'Chinese Academy of Sciences, China', gridKm: 28 },
	{ id: 'EC_Earth3P_HR', name: 'EC-Earth3P-HR', from: 'EC-Earth consortium, Europe', gridKm: 29 },
	{ id: 'CMCC_CM2_VHR4', name: 'CMCC-CM2-VHR4', from: 'CMCC, Italy', gridKm: 30 },
	{ id: 'NICAM16_8S', name: 'NICAM16-8S', from: 'JAMSTEC, Japan', gridKm: 31 },
	{ id: 'MPI_ESM1_2_XR', name: 'MPI-ESM1-2-XR', from: 'Max Planck Institute for Meteorology, Germany', gridKm: 51 }
] as const;
export type ClimateModelId = (typeof CLIMATE_MODELS)[number]['id'];

/** Variables that have been read, with the unit the service must answer in. */
const UNITS = { temperature_2m_mean: '°C', temperature_2m_max: '°C', temperature_2m_min: '°C' } as const;
export type DailyVariable = keyof typeof UNITS;

export interface DailyRequest {
	/** Degrees north, −90 to 90. Two decimals are sent, about 1 km. */
	latitude: number;
	/** Degrees east, −180 to 180. */
	longitude: number;
	variable: DailyVariable;
	models: readonly ClimateModelId[];
	/** First and last day, `YYYY-MM-DD`, in 1950 to 2050. */
	from: string;
	to: string;
}

export interface DailySeries {
	/** The point that was sent. */
	latitude: number;
	longitude: number;
	/** The centre of the grid cell the service answered from. It does not give the cell's height. */
	cell: { latitude: number; longitude: number };
	/**
	 * Metres: the height of the point that was sent, from a 90 m elevation model, and not that of the cell.
	 * The service has shifted every temperature to it: T + (height of the cell − elevation) × 0.0065 °C per m.
	 */
	elevation: number;
	variable: DailyVariable;
	unit: string;
	/** Every day asked for, in order, `YYYY-MM-DD`. Days are in UTC. */
	time: readonly string[];
	/** One per model, in the order asked. NaN where the service has no value. */
	models: { id: ClimateModelId; values: Float64Array; received: Date }[];
}

/**
 * - `invalid`: the request makes no sense; nothing was sent.
 * - `paced`: this page would pass the service's limit; nothing was sent.
 * - `limited`: the service answered HTTP 429.
 * - `refused`: it answered with another error.
 * - `unreachable`: no answer. The browser does not say why.
 * - `malformed`: an answer that is not what was asked for.
 */
export type OpenMeteoProblem = 'invalid' | 'paced' | 'limited' | 'refused' | 'unreachable' | 'malformed';

export class OpenMeteoError extends Error {
	override name = 'OpenMeteoError';
	constructor(
		readonly problem: OpenMeteoProblem,
		message: string,
		/** When it is worth trying again, if that is known. */
		readonly retryAfterSeconds?: number
	) {
		super(message);
	}
}

const DAY = 86_400_000;
const dayNumber = (date: string): number => (/^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00Z`) / DAY : NaN);
const dateOf = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);
const round2 = (degrees: number): number => Math.round(degrees * 100) / 100 + 0;

/**
 * How many calls the service counts for a request: one per two weeks, for up to
 * ten series, in proportion and at least one. Its `X-RateLimit-Cost` header
 * gave the same for the requests recorded in validation/degree-days.
 */
export function callsFor({ models, from, to }: Pick<DailyRequest, 'models' | 'from' | 'to'>): number {
	if (models.length === 0) return 0;
	const days = dayNumber(to) - dayNumber(from) + 1;
	return Math.max(1, (days / 14) * (models.length / 10));
}

function checkRequest({ latitude, longitude, models, from, to }: DailyRequest): void {
	const refuse = (what: string): never => {
		throw new OpenMeteoError('invalid', what);
	};
	if (!(latitude >= -90 && latitude <= 90)) refuse('the latitude must be a number from −90 to 90');
	if (!(longitude >= -180 && longitude <= 180)) refuse('the longitude must be a number from −180 to 180');
	if (models.length === 0) refuse('choose at least one climate model');
	if (!(dayNumber(from) >= dayNumber('1950-01-01') && dayNumber(to) <= dayNumber('2050-12-31') && dayNumber(from) <= dayNumber(to))) {
		refuse('the days must be in order and lie in 1950 to 2050');
	}
}

export function requestUrl(request: DailyRequest): string {
	const url = new URL(ENDPOINT);
	url.search = new URLSearchParams({
		latitude: String(round2(request.latitude)),
		longitude: String(round2(request.longitude)),
		start_date: request.from,
		end_date: request.to,
		models: request.models.join(','),
		daily: request.variable
	}).toString();
	return url.href;
}

/** Turn an answer into series, or throw: a day, a model or a unit that is not the one asked for is an error, never a guess. */
export function parseAnswer(text: string, request: DailyRequest, received: Date): DailySeries {
	const bad = (what: string): never => {
		throw new OpenMeteoError('malformed', `its answer could not be used: ${what}`);
	};
	type Json = { [key: string]: unknown };
	const object = (value: unknown, what: string): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : bad(`${what} is missing`));
	const finite = (value: unknown, what: string): number => (typeof value === 'number' && Number.isFinite(value) ? value : bad(`${what} is not a number`));

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		bad('it is not JSON');
	}
	const answer = object(parsed, 'the answer');
	const daily = object(answer.daily, 'the daily data');
	const units = object(answer.daily_units, 'the list of units');
	const cell = { latitude: finite(answer.latitude, 'the latitude'), longitude: finite(answer.longitude, 'the longitude') };
	const elevation = finite(answer.elevation, 'the elevation');

	const first = dayNumber(request.from);
	const days = dayNumber(request.to) - first + 1;
	const time = Array.from({ length: days }, (_, i) => dateOf(first + i));
	const given = daily.time;
	if (!Array.isArray(given) || given.length !== days || time.some((date, i) => given[i] !== date)) bad('its days are not the ones asked for');

	const models = request.models.map((id) => {
		// The service adds the model to the name only when several were asked for.
		const key = request.models.length === 1 ? request.variable : `${request.variable}_${id}`;
		const values = daily[key];
		if (!Array.isArray(values) || values.length !== days) return bad(`${id} does not have one value per day`);
		if (units[key] !== UNITS[request.variable]) bad(`the unit of ${id} is ${JSON.stringify(units[key])}`);
		return { id, received, values: Float64Array.from(values, (v: unknown, i) => (v === null ? NaN : finite(v, `${id} on ${time[i]}`))) };
	});
	return { latitude: round2(request.latitude), longitude: round2(request.longitude), cell, elevation, variable: request.variable, unit: UNITS[request.variable], time, models };
}

/** The `reason` the service gives with an error, if it gives one, without its full stop. */
function reasonIn(text: string): string {
	try {
		const { reason } = JSON.parse(text) as { reason?: unknown };
		return typeof reason === 'string' ? reason.replace(/\.$/, '') : '';
	} catch {
		return '';
	}
}

export interface ReaderOptions {
	fetch?: typeof globalThis.fetch;
	/** Milliseconds. */
	now?: () => number;
	timeoutMs?: number;
}

/** Reads and remembers. One per tab, so that every page shares the answers and the count of calls: `openMeteo()`. */
export class OpenMeteoReader {
	private readonly held = new Map<string, { series: DailySeries; model: DailySeries['models'][number] }>();
	private readonly answers = writable(0);
	private readonly pending = new Map<string, Promise<void>>();
	private sent: { at: number; calls: number }[] = [];
	private readonly fetch: typeof globalThis.fetch;
	private readonly now: () => number;
	private readonly timeoutMs: number;

	constructor({ fetch = (...args) => globalThis.fetch(...args), now = () => Date.now(), timeoutMs = 60_000 }: ReaderOptions = {}) {
		this.fetch = fetch;
		this.now = now;
		this.timeoutMs = timeoutMs;
	}

	private key(request: DailyRequest, model: ClimateModelId): string {
		return requestUrl({ ...request, models: [model] });
	}

	/** A cue to check `missing` again when any page in this tab receives an answer. */
	get revision(): Readable<number> {
		return this.answers;
	}

	/** The models a call of `daily` would have to ask the service for. None means that nothing would be sent. */
	missing(request: DailyRequest): ClimateModelId[] {
		return request.models.filter((model) => !this.held.has(this.key(request, model)));
	}

	/**
	 * One series per model. Answers are kept until the tab closes; only models
	 * not held yet are asked for, in one request. Rejects with an OpenMeteoError.
	 */
	async daily(request: DailyRequest): Promise<DailySeries> {
		checkRequest(request);
		const models = this.missing(request);
		if (models.length > 0) {
			const wanted = { ...request, models };
			const url = requestUrl(wanted);
			// A second call while the first is on its way waits for the same answer.
			let answer = this.pending.get(url);
			if (!answer) {
				answer = this.load(wanted, url).finally(() => this.pending.delete(url));
				this.pending.set(url, answer);
			}
			await answer;
		}
		const held = request.models.map((model) => this.held.get(this.key(request, model))!);
		return { ...held[0]!.series, models: held.map((h) => h.model) };
	}

	private async load(request: DailyRequest, url: string): Promise<void> {
		const sent = this.pace(callsFor(request));
		// Without data there is nothing to count, and someone whose connection dropped can try again at once.
		const uncount = () => (this.sent = this.sent.filter((s) => s !== sent));
		let response: Response;
		let text: string;
		try {
			response = await this.fetch(url, { signal: AbortSignal.timeout(this.timeoutMs), credentials: 'omit', referrerPolicy: 'no-referrer' });
			text = await response.text();
		} catch (err) {
			if ((err as Error | null)?.name === 'TimeoutError') throw new OpenMeteoError('unreachable', `it did not answer within ${this.timeoutMs / 1000} seconds`);
			uncount();
			throw new OpenMeteoError('unreachable', 'no answer came back. The connection, the service or something that blocks it may be the cause; the browser does not say which');
		}
		if (!response.ok) uncount();
		const reason = reasonIn(text);
		if (response.status === 429) {
			const after = Number(response.headers.get('retry-after') ?? NaN);
			throw new OpenMeteoError('limited', `it is not taking more requests from this internet address for now (HTTP 429)${reason ? `: “${reason}”` : ''}`, after > 0 ? after : undefined);
		}
		if (!response.ok) throw new OpenMeteoError('refused', `it refused the request (HTTP ${response.status})${reason ? `: “${reason}”` : ''}`);
		const series = parseAnswer(text, request, new Date(this.now()));
		for (const model of series.models) this.held.set(this.key(request, model.id), { series, model });
		this.answers.set(this.answers.get() + 1);
	}

	/** Count the calls, or throw if they would pass a limit. Other tabs and people behind the same address are not known here; the service counts them. */
	private pace(calls: number): { at: number; calls: number } {
		const now = this.now();
		this.sent = this.sent.filter((s) => now - s.at < LIMITS[2].seconds * 1000);
		for (const limit of LIMITS) {
			const window = limit.seconds * 1000;
			const recent = this.sent.filter((s) => now - s.at < window);
			let used = recent.reduce((sum, s) => sum + s.calls, 0);
			if (used + calls < limit.calls) continue;
			if (calls >= limit.calls) throw new OpenMeteoError('invalid', `this asks for ${Math.ceil(calls)} calls at once, and the service allows fewer than ${limit.calls} ${limit.per}. Choose fewer models`);
			// The oldest requests leave the window first.
			let free = now;
			for (const s of recent) {
				used -= s.calls;
				free = s.at + window;
				if (used + calls < limit.calls) break;
			}
			throw new OpenMeteoError('paced', `this would pass the ${limit.calls} calls ${limit.per} that the service allows, so nothing was sent`, Math.ceil((free - now) / 1000));
		}
		const entry = { at: now, calls };
		this.sent.push(entry);
		return entry;
	}
}

let shared: OpenMeteoReader | undefined;
/** The tab's reader. */
export const openMeteo = (): OpenMeteoReader => (shared ??= new OpenMeteoReader());
