import { afterEach, expect, test, vi } from 'vitest';
import { INTERACTIVE_EXPRESSION_BYTES } from '../runtime/constellation';
import { ask } from './loop';
import { providerModel } from './provider';
import { schema } from './actions';

const marker = 'credential_marker_123';
const settings = { key: marker, provider: 'openai' as const, model: 'stub', browser: true };
const question = 'What is in the graph?';
const db = {
	expressionMemoryLimit: INTERACTIVE_EXPRESSION_BYTES,
	query: vi.fn(async () => ({ columns: ['name'], rows: [{ name: 'forcing' }], elapsedMs: 1 }))
};
afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

function response(text: string) {
	const event = {
		type: 'response.completed',
		response: {
			status: 'completed', model: 'stub', usage: { input_tokens: 18, output_tokens: 10 },
			output: [{ type: 'message', content: [{ type: 'output_text', text }] }]
		}
	};
	return new Response('data: ' + JSON.stringify(event) + '\n\n');
}

test('shared provider client sends one schema-constrained prompt per turn and reports token counts', async () => {
	const onUsage = vi.fn();
	const calls: string[] = [];
	const model = providerModel({ ...settings, onUsage, fetch: async (url, init) => {
		expect(url).toBe('https://api.openai.com/v1/responses');
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + marker);
		expect(init?.redirect).toBe('error');
		const body = JSON.parse(String(init?.body));
		expect(body.store).toBe(false);
		expect(body.text.format.schema).toEqual(schema);
		expect(JSON.stringify(body)).not.toContain(marker);
		calls.push(body.input);
		return response(JSON.stringify({ action: calls.length === 1
			? { tool: 'query', store: 'knowledge', cypher: 'MATCH (n) RETURN n.name AS name' }
			: { tool: 'answer', text: 'Forcing.', citations: [] } }));
	} });
	const result = await ask({ db, model, question });
	expect(result.text).toEqual('Forcing.');
	expect(calls).toHaveLength(2);
	expect(calls[1]).toContain('forcing');
	expect(onUsage).toHaveBeenCalledTimes(2);
	expect(onUsage).toHaveBeenCalledWith({ input_tokens: 18, output_tokens: 10 });
	expect(JSON.stringify([result, db.query.mock.calls, onUsage.mock.calls])).not.toContain(marker);
});

test.each([400, 401, 402, 429, 503, 'reflected', 'broken', 'network'])('one call, no marker in errors, logs or reads on %s', async (problem) => {
	const logs = (['log', 'warn', 'error', 'debug', 'info'] as const).map((method) => vi.spyOn(console, method));
	const fetch = vi.fn(async () => {
		if (problem === 'network') throw new Error(marker);
		if (problem === 'broken') return response('{' + marker);
		if (problem === 'reflected') return response(JSON.stringify({
			action: { tool: 'query', store: 'atlas', cypher: "RETURN '" + marker + "'" }
		}).replace('credential', '\\u0063redential'));
		return new Response(JSON.stringify({ error: { message: marker } }), { status: Number(problem) });
	});
	const model = providerModel({ ...settings, fetch });
	const failure = await ask({ db, question, model }).catch((e: Error) => e);
	expect(failure).toBeInstanceOf(Error);
	if (!(failure instanceof Error)) return;
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(db.query).not.toHaveBeenCalled();
	expect(JSON.stringify([failure, failure.stack, logs.map((log) => log.mock.calls)])).not.toContain(marker);
	if (problem === 401 || problem === 402) expect(failure.message).toBe(problem === 401 ? 'bad-key' : 'spend-limit');
});

test('bad credentials fail before any browser request', () => {
	const fetch = vi.fn();
	expect(() => providerModel({ ...settings, fetch, key: marker + '\n' })).toThrow(/^bad-key$/);
	expect(fetch).not.toHaveBeenCalled();
});
