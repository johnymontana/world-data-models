// The two model providers behind one small interface, over `fetch`. The key is
// an argument: it is not stored, not logged and never part of an error. Models
// get no tools. The documentation pages this follows are listed in
// docs/features/paper-intake.md.

import { IntakeError } from './errors.mjs';
import { oneLine } from './plain.mjs';

/**
 * Model choices. `family` finds the newest model of a line in the provider's
 * own list; `fallback` is used when the list cannot be read. Checked against
 * both providers' documentation on 2027-01-01.
 */
export const MODELS = {
	anthropic: {
		extract: { family: /^claude-opus-(\d+)-(\d{1,2})$/, fallback: 'claude-opus-5-6' },
		check: { family: /^claude-sonnet-(\d+)-(\d{1,2})$/, fallback: 'claude-sonnet-5-6' }
	},
	openai: {
		extract: { family: /^gpt-(\d+)\.(\d+)-astra$/, fallback: 'gpt-6.3-astra' },
		check: { family: /^gpt-(\d+)\.(\d+)-sol$/, fallback: 'gpt-6.2-sol' }
	}
};

/**
 * How often a request is sent if the provider turns it away before it answers.
 * Once an answer has begun it is taken to be billed, so nothing is sent again from
 * here: the error says `again: true`, and the caller decides.
 */
const MAX_ATTEMPTS = 5;
/** A provider that asks for a longer wait than this is taken to have said no. */
const MAX_WAIT_MS = 120000;

/** Text from a provider, for a person: one line, without anything that looks like a key. */
function scrub(text, key) {
	let out = oneLine(typeof text === 'string' ? text : '');
	if (key) out = out.split(key).join('[key]');
	return out.replace(/\b(?:sk|pk|key)-[\w*.-]{3,}/gi, '[key]').slice(0, 300);
}

/** Events of a `text/event-stream` body, parsed. */
export async function* readEvents(body) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	try {
		for (;;) {
			const { done, value } = await reader.read();
			buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
			const parts = buffer.split(/\r\n\r\n|\n\n|\r\r/);
			buffer = done ? '' : parts.pop();
			for (const part of parts) {
				const data = part.split(/\r\n|\r|\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n');
				if (data && data !== '[DONE]') yield JSON.parse(data);
			}
			if (done) return;
		}
	} finally {
		reader.cancel().catch(() => {});
	}
}

const SPENT = new Set(['credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded', 'insufficient_quota', 'enforced_spend_limit_reached', 'contract_spend_limit_reached', 'billing_error']);

/**
 * What an error of either provider means. `error` is the object both put under
 * that name; `status` is undefined for an error inside a stream.
 * @returns {code, message, retry}
 */
export function explainError({ status, error = {}, provider, model, key }) {
	const type = String(error.type ?? '');
	const code = String(error.code ?? error.details?.error_code ?? '');
	const said = scrub(error.message, key);
	const who = { anthropic: 'Anthropic', openai: 'OpenAI' }[provider];
	const tell = (code, message, retry = false) => ({ code, message, retry });
	if (SPENT.has(code) || SPENT.has(type) || status === 402) return tell('spend-limit', `${who} says the account has no credit left or has reached a spending limit`);
	// What the provider says about a key can hold part of it, so it is not repeated.
	if (status === 401 && /\bCORS\b/.test(said)) return tell('browser-blocked', 'The organisation this key belongs to does not allow calls from a browser');
	if (status === 401 || type === 'authentication_error') return tell('bad-key', `${who} does not accept this key`);
	if (code === 'model_not_found' || (status === 404 && model)) return tell('no-model', `The model ${model} does not exist at ${who}, or this key may not use it`);
	if (status === 403 || type === 'permission_error') return tell('no-access', `${who} refuses this key for ${model ? `the model ${model}` : 'this request'}: ${said}`);
	if (code === 'context_length_exceeded' || status === 413 || /prompt is too long|context (?:window|length)|maximum context/i.test(said)) return tell('context-too-long', `The text is longer than ${model ?? 'the model'} can read`);
	if (status === 429 || type === 'rate_limit_error' || code === 'rate_limit_exceeded' || code === 'slow_down') return tell('rate-limited', `${who} limits how fast this key may ask`, true);
	if (status >= 500 || ['overloaded_error', 'api_error', 'timeout_error', 'server_error'].includes(type) || ['server_error', 'server_is_overloaded'].includes(code)) return tell('overloaded', `${who} is overloaded or has an internal error`, true);
	return tell('bad-request', `${who} rejected the request: ${said || `status ${status}`}`);
}

// Seconds or a date; OpenAI also sends milliseconds. In a browser the header can
// be hidden, and then the usual growing wait applies.
function waitFrom(headers, now) {
	const ms = Number(headers.get('retry-after-ms'));
	if (ms > 0) return ms;
	const after = headers.get('retry-after');
	if (!after) return undefined;
	const seconds = Number(after);
	return Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(after) - now()) || undefined;
}

const ANTHROPIC = {
	base: 'https://api.anthropic.com/v1',
	headers: (key, browser) => ({
		'x-api-key': key,
		'anthropic-version': '2026-10-21',
		// The provider asks for this as a sign that the caller knows the key is in the page.
		...(browser && { 'anthropic-dangerous-direct-browser-access': 'true' })
	}),
	path: '/messages',
	body: ({ model, system, prompt, schema, maxTokens, effort }) => ({
		model,
		max_tokens: maxTokens,
		stream: true,
		system,
		messages: [{ role: 'user', content: prompt }],
		output_config: { format: { type: 'json_schema', schema }, effort }
	}),
	// Before these the model has written nothing. Input that is counted is noticed by its usage.
	waiting: new Set(['message_start', 'ping']),
	async read(events, model, usage) {
		const text = new Map();
		let used;
		let stop;
		let ended = false;
		for await (const event of events) {
			if (event.type === 'error') return { error: event.error };
			if (event.type === 'message_start') {
				used = event.message?.model;
				const first = event.message?.usage ?? {};
				usage.input_tokens = (first.input_tokens ?? 0) + (first.cache_creation_input_tokens ?? 0) + (first.cache_read_input_tokens ?? 0);
				usage.output_tokens = first.output_tokens ?? 0;
			}
			// Blocks of thinking come before the text and are not part of the answer.
			if (event.type === 'content_block_start' && event.content_block?.type === 'text') text.set(event.index, event.content_block.text ?? '');
			if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') text.set(event.index, (text.get(event.index) ?? '') + event.delta.text);
			if (event.type === 'message_delta') {
				stop = event.delta?.stop_reason ?? stop;
				usage.output_tokens = event.usage?.output_tokens ?? usage.output_tokens;
			}
			if (event.type === 'message_stop') ended = true;
		}
		if (stop === 'refusal') throw new IntakeError('refused', `${model} declined to answer`);
		if (stop === 'max_tokens') throw new IntakeError('truncated', `The answer of ${model} was cut off at the limit`);
		if (stop === 'model_context_window_exceeded') throw new IntakeError('context-too-long', `The text is longer than ${model} can read`);
		if (stop === 'schema_enforcement_failed') throw new IntakeError('model-output', `${model} could not keep to the schema`, { again: true });
		if (stop === undefined || !ended) throw new IntakeError('network', 'The answer broke off', { again: true });
		if (stop !== 'end_turn') throw new IntakeError('bad-response', `${model} stopped for a reason that is not handled: ${scrub(String(stop))}`);
		return { text: [...text.entries()].sort((a, b) => a[0] - b[0]).map(([, part]) => part).join(''), model: used ?? model, usage };
	},
	async list(get) {
		const models = [];
		let after = '';
		for (let page = 0; page < 10; page++) {
			const body = await get(`/models?limit=1000${after}`);
			models.push(...(Array.isArray(body?.data) ? body.data : []));
			if (!body?.has_more || !body.last_id) break;
			after = `&after_id=${encodeURIComponent(body.last_id)}`;
		}
		return models.filter((model) => model.capabilities?.structured_outputs?.supported !== false);
	}
};

const OPENAI = {
	base: 'https://api.openai.com/v1',
	headers: (key) => ({ authorization: `Bearer ${key}` }),
	path: '/responses',
	body: ({ model, system, prompt, schema, schemaName, maxTokens, effort }) => ({
		model,
		instructions: system,
		input: prompt,
		max_output_tokens: maxTokens,
		reasoning: { effort },
		stream: true,
		// The default keeps the response at the provider for at least 30 days.
		store: false,
		text: { format: { type: 'json_schema', name: schemaName, schema, strict: true } }
	}),
	// Before these the model has written nothing. Tokens are reported only at the end,
	// and for a response that fails not always, so what came before has to tell.
	waiting: new Set(['response.created', 'response.queued', 'response.in_progress', 'response.failed']),
	async read(events, model, usage) {
		let response;
		for await (const event of events) {
			if (event.type === 'error') return { error: event.error ?? { code: event.code, message: event.message } };
			if (['response.completed', 'response.incomplete', 'response.failed'].includes(event.type)) response = event.response;
		}
		if (!response) throw new IntakeError('network', 'The answer broke off', { again: true });
		usage.input_tokens = response.usage?.input_tokens ?? 0;
		usage.output_tokens = response.usage?.output_tokens ?? 0;
		if (response.status === 'failed') return { error: response.error ?? {} };
		const parts = (response.output ?? []).filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
		if (parts.some((part) => part.type === 'refusal')) throw new IntakeError('refused', `${model} declined to answer`);
		if (response.status === 'incomplete') {
			const filtered = response.incomplete_details?.reason === 'content_filter';
			throw new IntakeError(filtered ? 'refused' : 'truncated', filtered ? `The answer of ${model} was stopped by a content filter` : `The answer of ${model} was cut off at the limit`);
		}
		if (response.status !== 'completed') throw new IntakeError('bad-response', `${model} ended in a state that is not handled: ${scrub(String(response.status))}`);
		return { text: parts.filter((part) => part.type === 'output_text').map((part) => part.text).join(''), model: response.model ?? model, usage };
	},
	async list(get) {
		const body = await get('/models');
		const now = Date.now() / 1000;
		return (Array.isArray(body?.data) ? body.data : []).filter((model) => !(model.shutdown_date && (typeof model.shutdown_date === 'number' ? model.shutdown_date < now : Date.parse(model.shutdown_date) / 1000 < now)));
	}
};
const APIS = { anthropic: ANTHROPIC, openai: OPENAI };

/** The same events; `begin` is called at the first that shows the model at work. */
async function* noticing(events, waiting, begin) {
	for await (const event of events) {
		if (event.type !== 'error' && !waiting.has(event.type)) begin();
		yield event;
	}
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param options
 *   provider  'anthropic' or 'openai'
 *   key       the caller's API key
 *   fetch     the host's fetch
 *   browser   true in a page: sends what the provider requires of one
 *   signal    AbortSignal to stop
 *   sleep, random, now, onWait   for tests and progress; onWait({seconds, reason})
 * @returns {name, listModels(), chooseModels(wanted), call(request)}
 */
export function createProvider({ provider, key, fetch, browser = false, signal, sleep = defaultSleep, random = Math.random, now = Date.now, onWait = () => {} }) {
	if (!Object.hasOwn(APIS, provider)) throw new IntakeError('bad-request', 'The provider must be anthropic or openai');
	const api = APIS[provider];
	// Checked here because a header with a line break makes `fetch` throw an error
	// that repeats the header.
	if (typeof key !== 'string' || !/^[\x21-\x7e]{8,500}$/.test(key)) throw new IntakeError('bad-key', 'This does not look like an API key: it is empty, or has spaces or line breaks in it');

	async function request(path, body, model, read) {
		let last;
		for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
			if (attempt > 0) {
				const wait = last.wait ?? Math.min(8000, 500 * 2 ** (attempt - 1)) * (0.75 + random() / 2);
				if (wait > MAX_WAIT_MS) break;
				onWait({ seconds: Math.ceil(wait / 1000), reason: last.message });
				await sleep(wait);
			}
			signal?.throwIfAborted();
			let response;
			try {
				response = await fetch(api.base + path, {
					method: body ? 'POST' : 'GET',
					// A redirect would take the key to wherever it points.
					redirect: 'error',
					headers: { ...api.headers(key, browser), ...(body && { 'content-type': 'application/json' }) },
					...(body && { body: JSON.stringify(body) }),
					...(signal && { signal })
				});
			} catch {
				signal?.throwIfAborted();
				last = { code: 'network', message: `${new URL(api.base).host} could not be reached` };
				continue;
			}
			if (!response.ok) {
				const parsed = await response.json().catch(() => null);
				const problem = explainError({ status: response.status, error: parsed?.error ?? {}, provider, model, key });
				last = { ...problem, wait: waitFrom(response.headers, now) };
				if (!problem.retry || response.headers.get('x-should-retry') === 'false') break;
				continue;
			}
			const usage = { input_tokens: 0, output_tokens: 0 };
			let begun = false;
			let result;
			try {
				result = await read(response, usage, () => (begun = true));
			} catch (error) {
				signal?.throwIfAborted();
				if (!body && !(error instanceof IntakeError)) {
					last = { code: 'network', message: 'The answer broke off or could not be read' };
					continue;
				}
				const problem = error instanceof IntakeError ? error : new IntakeError('network', 'The answer broke off or could not be read', { again: true });
				throw Object.assign(problem, body && { usage });
			}
			if (result?.error) {
				last = explainError({ error: result.error, provider, model, key });
				// An error in place of an answer is a request turned away. One in the middle of an
				// answer may be billed, also if the provider does not say how much.
				if (begun || usage.input_tokens + usage.output_tokens > 0) throw new IntakeError(last.code, last.message, { usage, again: last.retry });
				if (!last.retry) break;
				continue;
			}
			return result;
		}
		throw new IntakeError(last.code, last.message);
	}

	const listModels = async () => {
		const models = await api.list((path) => request(path, undefined, undefined, (response) => response.json()));
		return models.map((model) => model.id).filter((id) => typeof id === 'string' && /^[\w.:-]{1,100}$/.test(id));
	};

	return {
		name: provider,
		listModels,
		/**
		 * @param wanted  {extract?, check?}: models the caller names
		 * @param steps   the steps this provider will answer. The notes are about these only
		 * @returns {extract, check, notes}: what the caller wants, or the newest of each line this key can see
		 */
		async chooseModels(wanted = {}, steps = ['extract', 'check']) {
			const notes = [];
			const chosen = { extract: wanted.extract, check: wanted.check };
			if (steps.every((step) => chosen[step])) return { ...chosen, notes };
			let ids = [];
			try {
				ids = await listModels();
			} catch (error) {
				// A key may be limited to calling models. Anything else would also stop the calls.
				if (!['no-access', 'no-model', 'bad-response'].includes(error.code)) throw error;
				notes.push('This key may not list models, so the documented defaults are used');
			}
			for (const step of ['extract', 'check']) {
				if (chosen[step]) continue;
				const { family, fallback } = MODELS[provider][step];
				const newest = ids.map((id) => family.exec(id)).filter(Boolean).sort((a, b) => b[1] - a[1] || b[2] - a[2])[0]?.[0];
				if (steps.includes(step) && !newest && ids.length > 0 && !ids.includes(fallback)) notes.push(`The list of models this key can use has none of the expected kind for the ${step} step`);
				chosen[step] = newest ?? fallback;
			}
			// A key that sees one line only still gets a check, by the same model.
			if (ids.length > 0 && !wanted.check && !ids.includes(chosen.check) && ids.includes(chosen.extract)) chosen.check = chosen.extract;
			if (ids.length > 0 && !wanted.extract && !ids.includes(chosen.extract) && ids.includes(chosen.check)) chosen.extract = chosen.check;
			if (steps.length > 1 && chosen.check === chosen.extract) notes.push('Extraction and check use the same model, so the check is less independent');
			return { ...chosen, notes };
		},
		/**
		 * One call that returns JSON in a schema.
		 * @param request {model, system, prompt, schema, schemaName, maxTokens, effort}
		 * @returns {text, model, usage: {input_tokens, output_tokens}}; text is not parsed or trusted.
		 *          An error after the answer began has the `usage` so far, which is
		 *          zero if the provider gave none, and `again: true` if another try may help
		 */
		call: (input) => request(api.path, api.body(input), input.model, (response, usage, begin) => api.read(noticing(readEvents(response.body), api.waiting, begin), input.model, usage))
	};
}

/**
 * Two providers as one: the first answers the extraction, the second the check.
 * Neither stands in for the other, so if one fails, the run ends with its error.
 * Each keeps its own key and its own address; a request is only handed on.
 *
 * Two clients of the same provider are not two providers, and the first is returned.
 * With `check: false`, runIntake requests only extraction and never contacts the checker.
 * @returns {name, checkName, chooseModels(wanted, steps), call(request)}. `name` is that
 *          of the extracting provider, `checkName` that of the checking one
 */
export function crossProvider(extracting, checking) {
	if (extracting.name === checking.name) return extracting;
	// Its answers are read by hand and are no provider's, which reports would have to tell apart.
	if ([extracting.name, checking.name].includes('file')) throw new IntakeError('bad-request', 'The file provider answers both steps or none');
	const answering = { extract: extracting, check: checking };
	const choose = async (step, wanted) => {
		const provider = answering[step];
		if (!provider.chooseModels) return { model: wanted ?? provider.name, notes: [] };
		const chosen = await provider.chooseModels({ [step]: wanted }, [step]);
		return { model: chosen[step], notes: (chosen.notes ?? []).map((note) => `${provider.name}: ${note}`) };
	};
	return {
		name: extracting.name,
		checkName: checking.name,
		/**
		 * If a check is requested, ask its provider before anything is paid for, even for a named model,
		 * so a bad key for the check is noticed first. A bad key for the extraction costs
		 * nothing: the first request for an answer is turned away.
		 */
		async chooseModels(wanted = {}, steps = ['extract', 'check']) {
			const chosen = { notes: [] };
			for (const step of ['extract', 'check']) {
				if (!steps.includes(step)) continue;
				const { model, notes } = await choose(step, wanted[step]);
				chosen[step] = model;
				chosen.notes.push(...notes);
			}
			// A named model is not looked up, which would leave the key untried until the check.
			if (steps.includes('check') && wanted.check) await choose('check');
			return chosen;
		},
		async call(request) {
			if (!Object.hasOwn(answering, request.step)) throw new IntakeError('bad-request', 'A request to two providers must say which step it belongs to');
			return answering[request.step].call(request);
		}
	};
}
