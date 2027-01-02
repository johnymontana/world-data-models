// One worker per import. Only the start message carries keys. The page
// terminates the worker on done, failed or stopped, before offering Keep.
import {
	createProvider, crossProvider, IntakeError, readDoi, runIntake, STOP_CODES, TOOL_VERSION,
	type Fetch, type IntakeResult, type Progress, type ProviderName, type SourceRecord, type StopCode, type SuppliedText
} from '../../../../intake/core/index.mjs';
import type { Entry, Source } from '../../../../knowledge/core/index.mjs';
import type { Reference } from '../library/reference';

export interface Start {
	type: 'start';
	doi: string;
	keys: Partial<Record<ProviderName, string>>;
	extract: ProviderName;
	text?: SuppliedText;
	file?: File;
	reference: Reference;
	library: Entry[];
	/** Every entry id of each import, grouped by the source whose text was read. */
	groups: Record<string, string[]>;
}

export type WorkerIn = Start | { type: 'confirm'; accept: boolean } | { type: 'stop' };
export type WorkerOut =
	| { type: 'progress'; progress: Progress }
	| { type: 'confirm'; source: SourceRecord; doubts: string[]; replaces?: string }
	| { type: 'done'; result: IntakeResult; replaces?: string }
	| { type: 'stopped' }
	| { type: 'failed' };

const registries = ['https://api.crossref.org', 'https://api.datacite.org', 'https://api.openalex.org'];
const providers = { openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com' };

function failure(code: StopCode, models?: IntakeResult['models']): IntakeResult {
	return {
		format: 1, tool_version: TOOL_VERSION, finished_at: new Date().toISOString(),
		status: 'failed', error: { code, message: STOP_CODES[code] }, models
	};
}

async function readFile(file: File): Promise<SuppliedText> {
	const format = /\.html?$/i.test(file.name) ? 'html' : /\.xml$/i.test(file.name) ? 'xml' : /\.txt$/i.test(file.name) ? 'plain' : undefined;
	if (!format) throw new IntakeError('wrong-text');
	const text = await file.text().catch(() => { throw new IntakeError('wrong-text'); });
	if (text.startsWith('%PDF-') || text.includes('\0')) throw new IntakeError('wrong-text');
	return { text, format };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', stop);
			resolve();
		}, ms);
		function stop() {
			clearTimeout(timer);
			reject(signal.reason);
		}
		signal.addEventListener('abort', stop, { once: true });
	});
}

type Send = (message: WorkerOut) => void;

/** The message handler is also exercised with the recorded answers in Node. */
export function workerApi(send: Send, request: Fetch) {
	const controller = new AbortController();
	const { signal } = controller;
	let started = false;
	let answer: ((accept: boolean) => void) | undefined;

	async function start({ doi, keys, extract, text, file, reference, library, groups }: Start) {
		let approved = false;
		let previous: Source | undefined;
		const secrets = Object.values(keys).filter(Boolean);
		const escaped = secrets.map((key) => JSON.stringify(key).slice(1, -1));
		const containsKey = (json: string) => escaped.some((key) => json.includes(key));
		// Even an unexpected echo in a successful answer (for example in the
		// model id) may neither reach the page nor be sent on to the checker.
		const post = (message: WorkerOut) => {
			signal.throwIfAborted();
			if (containsKey(JSON.stringify(message))) throw new IntakeError('bad-response');
			send(message);
		};

		const wait = (ms: number) => sleep(ms, signal);
		const scoped = (provider?: ProviderName): Fetch => async (url, init) => {
			signal.throwIfAborted();
			const { origin, protocol, username, password } = new URL(url);
			const allowed = provider ? approved && origin === providers[provider] : registries.includes(origin);
			const address = decodeURIComponent(url).toLowerCase();
			const exposed = secrets.some((key) => address.includes(key.toLowerCase())) || (typeof init?.body === 'string' && containsKey(init.body));
			if (!allowed || protocol !== 'https:' || username || password || exposed) {
				// Stop the whole run. A fetch exception alone would be retried.
				controller.abort();
				send({ type: 'failed' });
				signal.throwIfAborted();
			}
			return request(url, { ...init, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
		};
		const client = (provider: ProviderName) => createProvider({
			provider, key: keys[provider] ?? '', fetch: scoped(provider), browser: true, signal, sleep: wait
		});
		if (keys.openai && keys.openai === keys.anthropic) throw new IntakeError('bad-key');
		const other = extract === 'openai' ? 'anthropic' : 'openai';
		const provider = keys[other] === undefined ? client(extract) : crossProvider(client(extract), client(other));
		const supplied = file ? await readFile(file) : text;
		const known = [...reference.entries, ...library];
		const retired = reference.retired.map(({ entry }) => (entry as { id: string }).id);

		// A preprint can lead to a published paper already in the library.
		// Replay those registry records on the second resolution of the DOI.
		const records = new Map<string, Response>();
		const registry = scoped();
		const fetch: Fetch = async (url, init) => {
			const saved = records.get(url);
			if (previous && saved) return saved.clone();
			const response = await registry(url, init);
			if (library.length && !previous) records.set(url, response.clone());
			return response;
		};
		const run = () => runIntake(doi, {
			host: { fetch, sleep: wait }, provider, text: supplied, known, retired,
			local: { library, replaces: previous ? groups[previous.id] : undefined },
			onProgress: (progress) => post({ type: 'progress', progress }),
			async confirm({ source, doubts }) {
				records.clear();
				// The text can belong to the resolved article or, with supplied
				// text, to the requested preprint. Rule out a mismatch before paying.
				if (previous && previous.doi !== source.doi && !(supplied && previous.doi === readDoi(doi))) {
					throw new IntakeError('not-valid');
				}
				approved = await new Promise<boolean>((resolve) => {
					answer = resolve;
					post({ type: 'confirm', source, doubts, replaces: previous?.id });
				});
				return approved;
			}
		});
		let result = await run();
		const shared = (doi?: string) => reference.entries.some((entry) => entry.type === 'Source' && entry.doi === doi);
		if (result.status === 'known' && !shared(result.doi)) {
			const knownId = result.known_id;
			const prior = knownId && Object.entries(groups).find(([, ids]) => ids.includes(knownId));
			// runIntake excludes replaces by id. Never mask an id that has
			// meanwhile entered the shared graph, even under a different DOI.
			if (!prior || reference.entries.some((entry) => prior[1].includes(entry.id))) throw new IntakeError('not-valid');
			const source = library.find((entry) => entry.id === prior[0]);
			if (source?.type !== 'Source' || !source.doi || retired.includes(source.id)) throw new IntakeError('not-valid');
			previous = source;
			result = await run();
			// Two independent local imports would need two replacement decisions.
			if (result.status === 'known' && !shared(result.doi)) throw new IntakeError('not-valid');
		}
		if (result.status === 'entries') {
			// Library.import replaces by provenance.source_id. A change of
			// version or metadata could have generated a different id.
			const id = result.provenance?.source_id;
			const changed = previous && (id !== previous.id || previous.doi !== (result.text?.of ?? result.doi));
			if (!id || !approved || changed || (!previous && Object.hasOwn(groups, id))) result = failure('not-valid', result.models);
		}
		if (result.error) result.error.message = STOP_CODES[result.error.code];
		post({ type: 'done', result, replaces: previous?.id });
	}

	return async (message: WorkerIn) => {
		if (signal.aborted) return;
		if (message.type === 'stop') {
			controller.abort();
			answer?.(false);
			send({ type: 'stopped' });
		} else if (message.type === 'confirm') {
			answer?.(message.accept === true);
			answer = undefined;
		} else if (message.type === 'start' && !started) {
			started = true;
			try {
				await start(message);
			} catch (error) {
				if (signal.aborted) return;
				// Never transfer an exception or an untrusted error message.
				if (!(error instanceof IntakeError)) return send({ type: 'failed' });
				send({ type: 'done', result: failure(error.code) });
			}
		}
	};
}
