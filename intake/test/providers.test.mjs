import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODELS, STOP_CODES, createProvider } from '../core/index.mjs';
import { anthropicError, anthropicStream, failure, lists, openaiStream, stream } from './streams.mjs';

const KEY = 'sk-test-0123456789abcdef';
const request = { model: 'a-model', system: 'Rules.', prompt: 'Text.', schema: { type: 'object' }, schemaName: 'name', maxTokens: 1000, effort: 'high' };

/** A provider whose fetch plays answers in turn and keeps what it was sent. */
function make(provider, answers, more = {}) {
	const sent = [];
	const waits = [];
	const queue = [...answers];
	const client = createProvider({
		provider, key: KEY, random: () => 0.5, now: () => Date.parse('2027-01-01T00:00:00Z'), sleep: async (ms) => void waits.push(ms), ...more,
		fetch: async (url, init) => {
			sent.push({ url, ...init, body: init.body && JSON.parse(init.body) });
			const next = queue.length > 1 ? queue.shift() : queue[0];
			const answer = typeof next === 'function' ? next() : next;
			if (answer instanceof Error) throw answer;
			return answer;
		}
	});
	return { client, sent, waits };
}
const fails = async (provider, answer, code, { attempts = 1, call = (client) => client.call(request) } = {}) => {
	const { client, sent } = make(provider, [answer]);
	const error = await call(client).then(() => assert.fail(`no ${code}`), (problem) => problem);
	assert.equal(error.code, code, error.message);
	assert.ok(Object.hasOwn(STOP_CODES, code));
	assert.equal(sent.length, attempts, code);
	assert.ok(!`${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause}`.includes(KEY));
	return error;
};

test('a request to Anthropic', async () => {
	const { client, sent } = make('anthropic', [() => stream(anthropicStream('{"a":"−0.5 °C"}'))]);
	assert.deepEqual(await client.call(request), { text: '{"a":"−0.5 °C"}', model: 'claude-test', usage: { input_tokens: 120, output_tokens: 42 } });
	const [{ url, method, headers, body, redirect }] = sent;
	assert.deepEqual([url, method, redirect], ['https://api.anthropic.com/v1/messages', 'POST', 'error']);
	assert.deepEqual(headers, { 'x-api-key': KEY, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' });
	assert.deepEqual(body, { model: 'a-model', max_tokens: 1000, stream: true, system: 'Rules.', messages: [{ role: 'user', content: 'Text.' }], output_config: { format: { type: 'json_schema', schema: { type: 'object' } }, effort: 'high' } });
	const page = make('anthropic', [() => stream(anthropicStream('{}'))], { browser: true });
	await page.client.call(request);
	assert.equal(page.sent[0].headers['anthropic-dangerous-direct-browser-access'], 'true');
});

test('a request to OpenAI', async () => {
	const { client, sent } = make('openai', [() => stream(openaiStream('{"a":"−0.5 °C"}'))]);
	assert.deepEqual(await client.call(request), { text: '{"a":"−0.5 °C"}', model: 'gpt-test', usage: { input_tokens: 120, output_tokens: 42 } });
	const [{ url, headers, body }] = sent;
	assert.equal(url, 'https://api.openai.com/v1/responses');
	assert.deepEqual(headers, { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
	assert.deepEqual(body, { model: 'a-model', instructions: 'Rules.', input: 'Text.', max_output_tokens: 1000, reasoning: { effort: 'high' }, stream: true, store: false, text: { format: { type: 'json_schema', name: 'name', schema: { type: 'object' }, strict: true } } });
	assert.ok(!('tools' in body));
});

test('a key that is none never reaches a request or a message', () => {
	for (const key of ['', ' ', 'abc', 'sk-with a space', 'sk-broken\nheader: x', 'sk-ключ-0123456', undefined, null, 7]) {
		assert.throws(() => createProvider({ provider: 'openai', key, fetch: () => assert.fail('sent') }), (error) => error.code === 'bad-key' && !(key && String(key).length > 3 && error.message.includes(key)));
	}
	assert.throws(() => createProvider({ provider: 'constructor', key: KEY }), (error) => error.code === 'bad-request');
});

test('errors are told apart, and only passing ones are tried again', async () => {
	const a = (status, type, message = 'm', headers) => () => failure(status, { type, message }, headers);
	const o = (status, code, message = 'm', type = 'invalid_request_error') => () => Response.json({ error: { message, type, param: null, code } }, { status });
	await fails('anthropic', a(401, 'authentication_error', 'invalid x-api-key'), 'bad-key');
	await fails('anthropic', a(401, 'authentication_error', 'CORS requests are not allowed for this Organization'), 'browser-blocked');
	await fails('anthropic', a(403, 'permission_error'), 'no-access');
	await fails('anthropic', a(404, 'not_found_error', 'model: a-model'), 'no-model');
	await fails('anthropic', a(413, 'request_too_large'), 'context-too-long');
	await fails('anthropic', a(400, 'invalid_request_error', 'prompt is too long: 2000000 tokens'), 'context-too-long');
	await fails('anthropic', a(402, 'billing_error'), 'spend-limit');
	await fails('anthropic', a(429, 'rate_limit_error'), 'rate-limited', { attempts: 5 });
	await fails('anthropic', a(429, 'rate_limit_error', 'm', { 'retry-after': '9999' }), 'rate-limited');
	await fails('anthropic', a(529, 'overloaded_error'), 'overloaded', { attempts: 5 });
	await fails('anthropic', a(500, 'api_error', 'm', { 'x-should-retry': 'false' }), 'overloaded');
	const rejected = await fails('anthropic', a(400, 'invalid_request_error', `max_tokens: bad <b>${KEY}</b>\u202e sk-ant-other-1234`), 'bad-request');
	assert.match(rejected.message, /rejected the request: max_tokens/);
	assert.doesNotMatch(rejected.message, /sk-|\u202e/);
	const wrong = await fails('openai', o(401, 'invalid_api_key', `Incorrect API key provided: ${KEY.slice(0, 8)}****cdef.`), 'bad-key');
	assert.ok(!wrong.message.includes('cdef'), 'not even the part that the provider repeats');
	await fails('openai', o(404, 'model_not_found'), 'no-model');
	await fails('openai', o(429, 'insufficient_quota', 'm', 'insufficient_quota'), 'spend-limit');
	await fails('openai', o(429, 'rate_limit_exceeded', 'm', 'requests'), 'rate-limited', { attempts: 5 });
	await fails('openai', o(400, 'context_length_exceeded'), 'context-too-long');
	await fails('openai', o(503, 'server_is_overloaded', 'm', 'server_error'), 'overloaded', { attempts: 5 });
	await fails('openai', () => new Response('<html>Bad gateway</html>', { status: 502 }), 'overloaded', { attempts: 5 });
	for (const provider of ['anthropic', 'openai']) await fails(provider, new TypeError(`fetch failed for ${KEY}`), 'network', { attempts: 5 });
});

test('ways an answer can end that are no answer', async () => {
	const a = (more) => () => stream(anthropicStream('{}', more));
	await fails('anthropic', a({ stop: 'refusal' }), 'refused');
	await fails('anthropic', a({ stop: 'max_tokens' }), 'truncated');
	await fails('anthropic', a({ stop: 'model_context_window_exceeded' }), 'context-too-long');
	await fails('anthropic', a({ stop: 'schema_enforcement_failed' }), 'model-output');
	await fails('anthropic', a({ stop: 'tool_use' }), 'bad-response');
	await fails('anthropic', a({ end: false }), 'network');
	await fails('anthropic', () => stream(anthropicError('overloaded_error', 'Overloaded')), 'overloaded', { attempts: 5 });
	await fails('anthropic', () => stream('data: {"type":\n\n'), 'network');
	const o = (more) => () => stream(openaiStream('{}', more));
	await fails('openai', o({ content: [{ type: 'refusal', refusal: 'No.' }] }), 'refused');
	await fails('openai', o({ type: 'response.incomplete', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'truncated');
	await fails('openai', o({ type: 'response.incomplete', status: 'incomplete', incomplete_details: { reason: 'content_filter' } }), 'refused');
	await fails('openai', o({ type: 'response.failed', status: 'failed', error: { code: 'server_error', message: 'm' }, usage: null }), 'overloaded');
	await fails('openai', o({ type: 'response.failed', status: 'failed', error: { code: 'server_error', message: 'm' } }), 'overloaded');
	await fails('openai', () => stream('event: error\ndata: {"type":"error","code":"rate_limit_exceeded","message":"m"}\n\n'), 'rate-limited', { attempts: 5 });
	await fails('openai', () => stream('data: [DONE]\n\n'), 'network');
});

test('an answer that began is paid for, so it is counted and never sent for again from here', async () => {
	const problem = async (provider, text) => (({ usage, again }) => ({ usage, again }))(await fails(provider, () => stream(text), text.includes('overloaded') ? 'overloaded' : text.includes('schema_enforcement') ? 'model-output' : 'network'));
	assert.deepEqual(await problem('anthropic', anthropicStream('{}', { stop: 'schema_enforcement_failed' })), { usage: { input_tokens: 120, output_tokens: 42 }, again: true });
	const cut = anthropicStream('{}', { end: false });
	assert.equal((await problem('anthropic', cut)).usage.input_tokens, 120);
	const late = await problem('anthropic', `${cut}event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"m"}}\n\n`);
	assert.deepEqual([late.usage.input_tokens, late.again], [120, true]);
	const refused = await fails('anthropic', () => stream(anthropicStream('{}', { stop: 'refusal' })), 'refused');
	assert.deepEqual([refused.usage.output_tokens, refused.again], [42, undefined]);
});

test('an answer that began counts also when the provider reports no tokens for it', async () => {
	const sse = (...events) => () => stream(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
	const none = { input_tokens: 0, output_tokens: 0 };
	const created = [{ type: 'response.created', response: { status: 'queued' } }, { type: 'response.queued', response: {} }, { type: 'response.in_progress', response: {} }];
	const thinking = { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', summary: [] } };
	const delta = { type: 'response.output_text.delta', item_id: 'msg_1', delta: '{' };
	const error = { type: 'error', code: 'server_error', message: 'm' };
	const lost = { type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'm' }, output: [], usage: null } };
	for (const work of [thinking, delta]) {
		for (const end of [error, lost]) {
			const problem = await fails('openai', sse(...created, work, end), 'overloaded');
			assert.deepEqual([problem.usage, problem.again], [none, true]);
		}
	}
	const final = await fails('openai', sse(...created, delta, { ...error, code: 'insufficient_quota' }), 'spend-limit');
	assert.deepEqual([final.usage, final.again], [none, false]);
	const start = { type: 'message_start', message: { model: 'claude-test', usage: {} } };
	const overloaded = { type: 'error', error: { type: 'overloaded_error', message: 'm' } };
	const block = { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } };
	const problem = await fails('anthropic', sse(start, block, overloaded), 'overloaded');
	assert.deepEqual([problem.usage, problem.again], [none, true]);
	// Turned away before the model wrote anything: tried again here, and no answer to count.
	for (const [provider, events] of [['openai', [...created, error]], ['openai', [...created, lost]], ['openai', [error]], ['anthropic', [start, { type: 'ping' }, overloaded]]]) {
		assert.equal((await fails(provider, sse(...events), 'overloaded', { attempts: 5 })).usage, undefined);
	}
});

test('waiting follows the provider, and then the answer arrives', async () => {
	const good = () => stream(anthropicStream('{}'));
	const run = async (provider, headers, answer = good) => {
		const { client, waits } = make(provider, [() => failure(429, { type: 'rate_limit_error' }, headers), answer]);
		await client.call(request);
		return waits;
	};
	assert.deepEqual(await run('anthropic', { 'retry-after': '7' }), [7000]);
	assert.deepEqual(await run('anthropic', { 'retry-after': 'Fri, 01 Jan 2027 00:00:10 GMT' }), [10000]);
	assert.deepEqual(await run('openai', { 'retry-after-ms': '250' }, () => stream(openaiStream('{}'))), [250]);
	assert.deepEqual(await run('anthropic', {}), [500]);
	const { client, waits } = make('anthropic', [() => failure(529, { type: 'overloaded_error' })]);
	await assert.rejects(client.call(request));
	assert.deepEqual(waits, [500, 1000, 2000, 4000]);
});

test('a person can stop a call', async () => {
	const stop = new AbortController();
	const { client, sent } = make('openai', [() => { stop.abort(); return new TypeError('aborted'); }], { signal: stop.signal });
	await assert.rejects(client.call(request), { name: 'AbortError' });
	assert.equal(sent.length, 1);
});

test('the newest model of a line is chosen from the list, by number', async () => {
	const anthropic = make('anthropic', [() => Response.json(lists.anthropic)]);
	assert.deepEqual(await anthropic.client.chooseModels(), { extract: 'claude-opus-5-10', check: 'claude-sonnet-5-6', notes: [] });
	assert.equal(anthropic.sent[0].method, 'GET');
	assert.deepEqual(await make('openai', [() => Response.json(lists.openai)]).client.chooseModels(), { extract: 'gpt-6.3-astra', check: 'gpt-6.10-sol', notes: [] });
	const named = make('openai', [() => assert.fail('asked')]);
	assert.deepEqual(await named.client.chooseModels({ extract: 'x', check: 'y' }), { extract: 'x', check: 'y', notes: [] });
});

test('without a list the documented defaults are used, and that is said', async () => {
	for (const [provider, { extract, check }] of Object.entries(MODELS)) {
		for (const { family, fallback } of [extract, check]) assert.match(fallback, family);
		const closed = await make(provider, [() => failure(403, { type: 'permission_error', message: 'm' })]).client.chooseModels();
		assert.deepEqual([closed.extract, closed.check, closed.notes.length], [extract.fallback, check.fallback, 1]);
		await fails(provider, () => failure(401, { type: 'authentication_error' }), 'bad-key', { call: (client) => client.chooseModels() });
	}
	const one = await make('openai', [() => Response.json({ data: [{ id: 'gpt-6.3-astra' }] })]).client.chooseModels();
	assert.equal(one.check, 'gpt-6.3-astra');
	assert.match(one.notes.join(), /same model/);
});
