// One provider extracts and the other checks. Whole runs through the real
// clients, which read recorded streams.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toLibraryRows } from '../../knowledge/core/index.mjs';
import { MODELS, createProvider, crossProvider, reportMarkdown, runIntake } from '../core/index.mjs';
import { DOI, articleHtml, fakeHost, fakeProvider, known, modelClaim } from './cases.mjs';
import { anthropicStream, failure, lists, openaiStream, stream } from './streams.mjs';

const KEYS = { anthropic: 'sk-ant-marker-of-the-first-1111', openai: 'sk-proj-marker-of-the-second-2222' };
const HOSTS = { anthropic: 'api.anthropic.com', openai: 'api.openai.com' };
const WRITE = { anthropic: anthropicStream, openai: openaiStream };
const WAYS = [['anthropic', 'openai'], ['openai', 'anthropic']];

const good = { extract: JSON.stringify({ claims: [modelClaim()], outputs: [], follow_up: [] }), check: JSON.stringify({ verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] }) };
/** The step a request belongs to, read from what is sent and not from where it goes. */
const stepOf = (body) => {
	const { schema } = body.output_config?.format ?? body.text.format;
	return schema.properties.verdicts ? 'check' : 'extract';
};
const longArticle = () => articleHtml(Array.from({ length: 30 }, (_, i) => `<h2>${i + 3} Part</h2><p>${`Words ${i} of an invented and very long article. `.repeat(1200)}</p>`).join(''));

/**
 * A run of two providers; `answer({step, name, n, prompt})` may return a Response
 * in place of the good one, where n counts the requests of that step.
 */
async function run([extracting, checking], { answer = () => {}, list = () => {}, ...more } = {}) {
	const sent = [];
	const client = (name) => createProvider({
		provider: name, key: KEYS[name], sleep: async () => {},
		fetch: async (url, init) => {
			const step = init.body ? stepOf(JSON.parse(init.body)) : 'list';
			sent.push({ host: new URL(url).host, step, all: JSON.stringify([url, init]) });
			if (step === 'list') return list(name) ?? Response.json(lists[name]);
			return answer({ step, name, n: sent.filter((request) => request.step === step).length, prompt: init.body }) ?? stream(WRITE[name](good[step]), { size: 500 });
		}
	});
	const result = await runIntake(DOI, { known: known(), host: fakeHost(), local: { library: [] }, provider: crossProvider(client(extracting), client(checking)), ...more });
	return { result, sent, report: reportMarkdown(result) };
}
const posts = (sent) => sent.filter(({ step }) => step !== 'list').map(({ step, host }) => [step, host]);
/** Neither key went to the other provider, and none is in what a person gets. */
function keepsKeys({ sent, result, report }) {
	for (const [name, key] of Object.entries(KEYS)) {
		for (const { host, all } of sent) assert.equal(all.includes(key), host === HOSTS[name], `${name}'s key at ${host}`);
		for (const text of [JSON.stringify(result), report, result.error?.message ?? '']) assert.ok(!text.includes(key) && !text.includes(key.slice(-8)), name);
	}
}

test('every extraction goes to the first provider and every check to the second', async () => {
	for (const way of WAYS) {
		const [extracting, checking] = way.map((name) => HOSTS[name]);
		const short = await run(way);
		assert.equal(short.result.status, 'entries', short.result.error?.message);
		assert.deepEqual(posts(short.sent), [['extract', extracting], ['check', checking]]);
		const long = await run(way, { host: fakeHost({ pages: { 'https://journal.example.net/new-study': longArticle() } }) });
		assert.equal(long.result.status, 'entries', long.result.error?.message);
		assert.deepEqual(posts(long.sent), [...Array(3).fill(['extract', extracting]), ['check', checking]]);
		keepsKeys(short);
		keepsKeys(long);
	}
});

test('the result, the report and a local import say which provider did which step', async () => {
	const { result, report } = await run(['anthropic', 'openai']);
	assert.deepEqual([result.models.provider, result.models.check_provider, result.models.extract, result.models.check], ['anthropic', 'openai', 'claude-test', 'gpt-test']);
	assert.match(report, /- Provider of the extraction: anthropic\. Provider of the check: openai\n- extract: `claude-test`, 120 tokens in, 42 out\n- check: `gpt-test`, 120 tokens in, 42 out\n- Independent check: \*\*run\*\*/);
	assert.deepEqual([result.provenance.provider, result.provenance.model, result.provenance.check_provider, result.provenance.check_model, result.provenance.check_result], ['anthropic', 'claude-test', 'openai', 'gpt-test', 'passed']);
	const [claim] = toLibraryRows(result.entries, result.provenance, { reference: known(), library: [] }).nodes.Claim;
	assert.deepEqual([claim.provider, claim.check_provider, claim.check_model], ['anthropic', 'openai', 'gpt-test']);
	// Nothing was left to check, so no provider checked.
	const none = await run(['anthropic', 'openai'], { answer: ({ step }) => (step === 'extract' ? stream(anthropicStream('{"claims":[],"outputs":[],"follow_up":[]}')) : undefined) });
	assert.deepEqual([none.result.status, none.result.provenance.check_result, none.result.provenance.check_provider, none.result.provenance.check_model], ['entries', 'not-run', undefined, undefined]);
	assert.match(none.report, /Independent check: \*\*not run\*\*/);
});

function noCheck({ result, report }) {
	assert.ok(!('check_provider' in result.models));
	assert.doesNotMatch(report, /Provider of the check/);
	assert.match(report, /Independent check: \*\*not run\*\*/);
}

test('check: false makes no request to the checking provider, even to list its models', async () => {
	for (const way of WAYS) {
		for (const models of [{}, { check: 'named' }]) {
			const ended = await run(way, {
				check: false, models,
				list: (name) => name === way[1] ? failure(401, { type: 'authentication_error' }) : undefined
			});
			assert.equal(ended.result.status, 'entries', ended.result.error?.message);
			assert.equal(ended.result.claims.length, 1);
			assert.deepEqual(ended.sent.map(({ host, step }) => [host, step]), [[HOSTS[way[0]], 'list'], [HOSTS[way[0]], 'extract']]);
			noCheck(ended);
			keepsKeys(ended);
		}
	}
});

test('an empty or failed extraction names no checking provider', async () => {
	for (const way of WAYS) {
		const empty = await run(way, { answer: ({ name }) => stream(WRITE[name]('{"claims":[],"outputs":[],"follow_up":[]}')) });
		assert.equal(empty.result.status, 'entries');
		assert.deepEqual(empty.result.claims, []);
		const failed = await run(way, { answer: () => failure(401, { type: 'authentication_error' }) });
		assert.deepEqual([failed.result.status, failed.result.error.code], ['failed', 'bad-key']);
		for (const ended of [empty, failed]) {
			assert.deepEqual(posts(ended.sent), [['extract', HOSTS[way[0]]]]);
			noCheck(ended);
		}
	}
});

test('when the other provider rejects the only claim, the report names it and the provenance omits it', async () => {
	for (const way of WAYS) {
		const { result, report } = await run(way, {
			answer: ({ step, name }) => step === 'check' ? stream(WRITE[name]('{"verdicts":[{"claim":1,"difference":null,"verdict":"no"}]}')) : undefined
		});
		assert.equal(result.status, 'entries');
		assert.deepEqual(result.claims, []);
		assert.deepEqual(result.removed.map(({ step }) => step), ['check']);
		assert.match(report, new RegExp(`Provider of the check: ${way[1]}`));
		assert.match(report, /Independent check: \*\*run\*\*/);
		assert.equal(result.provenance.check_result, 'not-run');
		assert.ok(!('check_provider' in result.provenance) && !('check_model' in result.provenance));
	}
});

test('with one provider nothing is different', async () => {
	for (const name of Object.keys(KEYS)) {
		const { result, report, sent } = await run([name, name]);
		assert.deepEqual(posts(sent), [['extract', HOSTS[name]], ['check', HOSTS[name]]]);
		assert.ok(!('check_provider' in result.models) && !('check_provider' in result.provenance) && !('check_model' in result.provenance));
		assert.match(report, new RegExp(`\n- Provider: ${name}\n- extract: `));
	}
});

test('a run of two providers begins at most eight answers', async () => {
	const host = () => fakeHost({ pages: { 'https://journal.example.net/new-study': longArticle() } });
	for (const way of WAYS) {
		// The first answer to every prompt cannot be used.
		const seen = new Set();
		const unusable = ({ name, prompt }) => (seen.has(prompt) ? undefined : (seen.add(prompt), stream(WRITE[name]('no JSON'))));
		const worst = await run(way, { host: host(), answer: unusable });
		assert.equal(worst.result.status, 'entries', worst.result.error?.message);
		assert.deepEqual(posts(worst.sent).map(([step]) => step), [...Array(6).fill('extract'), 'check', 'check']);
		assert.equal(worst.result.models.calls.flatMap(({ usage }) => usage).length, 8);
		// And if the check never gives a usable one, it stops there.
		seen.clear();
		const never = await run(way, { host: host(), answer: (request) => (request.step === 'check' ? stream(WRITE[request.name]('no JSON')) : unusable(request)) });
		assert.deepEqual([never.result.status, never.result.error.code, posts(never.sent).length], ['failed', 'model-output', 8]);
	}
});

test('if the checking provider fails, the run ends with its code and proposes nothing', async () => {
	// What a provider says of a key can repeat it.
	const said = (name) => `Problem with ${KEYS[name]}`;
	const failures = {
		anthropic: {
			'bad-key': () => failure(401, { type: 'authentication_error', message: said('anthropic') }),
			'spend-limit': () => failure(402, { type: 'billing_error', message: said('anthropic') }),
			refused: () => stream(anthropicStream('', { stop: 'refusal' })),
			truncated: () => stream(anthropicStream(good.check, { stop: 'max_tokens' }))
		},
		openai: {
			'bad-key': () => Response.json({ error: { message: said('openai'), type: 'invalid_request_error', code: 'invalid_api_key' } }, { status: 401 }),
			'spend-limit': () => Response.json({ error: { message: said('openai'), type: 'insufficient_quota', code: 'insufficient_quota' } }, { status: 429 }),
			refused: () => stream(openaiStream('', { content: [{ type: 'refusal', refusal: 'No.' }] })),
			truncated: () => stream(openaiStream(good.check, { type: 'response.incomplete', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }))
		}
	};
	for (const way of WAYS) {
		for (const [code, respond] of Object.entries(failures[way[1]])) {
			const ended = await run(way, { answer: ({ step }) => (step === 'check' ? respond() : undefined) });
			const { result, sent, report } = ended;
			assert.deepEqual([result.status, result.error.code], ['failed', code]);
			for (const name of ['entries', 'claims', 'relations', 'provenance']) assert.equal(result[name], undefined, name);
			assert.deepEqual(posts(sent), [['extract', HOSTS[way[0]]], ['check', HOSTS[way[1]]]], 'not asked again, and not of the other');
			assert.match(report, /Nothing is proposed/);
			assert.doesNotMatch(report, /## Claims/);
			assert.match(report, new RegExp(`Provider of the check: ${way[1]}`));
			keepsKeys(ended);
		}
	}
});

test('a key the checking provider does not accept is noticed before anything is paid for', async () => {
	for (const way of WAYS) {
		const ended = await run(way, { list: (name) => (name === way[1] ? failure(401, { type: 'authentication_error', message: KEYS[name] }) : undefined) });
		assert.deepEqual([ended.result.status, ended.result.error.code, ended.result.entries, posts(ended.sent)], ['failed', 'bad-key', undefined, []]);
		keepsKeys(ended);
		// Also if the models are named, and nothing has to be chosen from a list.
		for (const models of [{ check: 'mine' }, { extract: 'yours', check: 'mine' }]) {
			const named = await run(way, { models, list: (name) => (name === way[1] ? failure(401, { type: 'authentication_error', message: KEYS[name] }) : undefined) });
			assert.deepEqual([named.result.status, named.result.error?.code, named.result.entries, posts(named.sent)], ['failed', 'bad-key', undefined, []]);
			keepsKeys(named);
		}
	}
});

test('a checking key that may not list models still checks with the model that is named', async () => {
	for (const way of WAYS) {
		const ended = await run(way, { models: { check: 'mine' }, list: (name) => (name === way[1] ? failure(403, { type: 'permission_error', message: 'm' }) : undefined) });
		assert.equal(ended.result.status, 'entries', ended.result.error?.message);
		assert.deepEqual(posts(ended.sent), [['extract', HOSTS[way[0]]], ['check', HOSTS[way[1]]]]);
		assert.equal(JSON.parse(JSON.parse(ended.sent.at(-1).all)[1].body).model, 'mine');
		assert.deepEqual(ended.result.models.notes, [], 'no default was used, so there is nothing to note');
	}
});

test('each provider chooses the model of its own step', async () => {
	const client = (name, answer, asked = []) => createProvider({ provider: name, key: KEYS[name], fetch: async (url) => (asked.push(url), answer()) });
	const list = (name, asked) => client(name, () => Response.json(lists[name]), asked);
	assert.deepEqual(await crossProvider(list('anthropic'), list('openai')).chooseModels(), { extract: 'claude-opus-5-10', check: 'gpt-6.10-sol', notes: [] });
	assert.deepEqual(await crossProvider(list('openai'), list('anthropic')).chooseModels(), { extract: 'gpt-6.3-astra', check: 'claude-sonnet-5-6', notes: [] });
	// A model that is named is used as it is. The checking provider is asked all the same, to try its key.
	const [first, second] = [[], []];
	assert.deepEqual(await crossProvider(list('anthropic', first), list('openai', second)).chooseModels({ check: 'mine' }), { extract: 'claude-opus-5-10', check: 'mine', notes: [] });
	assert.deepEqual([first.length, second.length], [1, 1]);
	assert.deepEqual(await crossProvider(list('anthropic', first), list('openai', second)).chooseModels({ extract: 'yours', check: 'mine' }), { extract: 'yours', check: 'mine', notes: [] });
	assert.deepEqual([first.length, second.length], [1, 2]);
	// Notes say whose they are, and are about the step that provider answers.
	const closed = () => failure(403, { type: 'permission_error', message: 'm' });
	const unsure = await crossProvider(client('anthropic', closed), list('openai')).chooseModels();
	assert.equal(unsure.extract, MODELS.anthropic.extract.fallback);
	assert.deepEqual(unsure.notes, ['anthropic: This key may not list models, so the documented defaults are used']);
	const oneLine = () => Response.json({ data: [{ id: 'gpt-6.3-astra' }] });
	assert.deepEqual(await crossProvider(client('openai', oneLine), list('anthropic')).chooseModels(), { extract: 'gpt-6.3-astra', check: 'claude-sonnet-5-6', notes: [] });
	const other = await crossProvider(list('anthropic'), client('openai', oneLine)).chooseModels();
	assert.equal(other.check, 'gpt-6.3-astra');
	assert.match(other.notes.join(), /^openai: [^,]*for the check step$/);
});

test('two that are not two, and a request without a step', async () => {
	const named = (name) => ({ ...fakeProvider(), name });
	const one = named('one');
	assert.equal(crossProvider(one, named('one')), one);
	for (const pair of [['file', 'one'], ['one', 'file']]) assert.throws(() => crossProvider(...pair.map(named)), { code: 'bad-request' });
	const both = crossProvider(one, named('two'));
	assert.deepEqual(await both.chooseModels({ check: 'mine' }), { extract: 'one', check: 'mine', notes: [] });
	for (const step of [undefined, 'constructor']) await assert.rejects(both.call({ step }), { code: 'bad-request' });
});
