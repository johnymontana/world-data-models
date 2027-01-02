import { expect, test } from 'vitest';
import { STOP_CODES, type IntakeResult, type ModelCall } from '../../../../intake/core/index.mjs';
import { messages, tokenSummary } from './messages';

test('every intake stop and source refusal has its own message', () => {
	const codes = [...Object.keys(STOP_CODES), 'known', 'retracted', 'notice'];
	expect(Object.keys(messages).sort()).toEqual(codes.sort());
	const texts = Object.values(messages).map((text) => text.trim());
	expect(texts).not.toContain('');
	expect(new Set(texts).size).toBe(codes.length);
});

function result(status: IntakeResult['status'], calls?: ModelCall[]): IntakeResult {
	return {
		format: 1,
		status,
		tool_version: 'test',
		finished_at: '2027-01-01T00:00:00Z',
		models: calls && { provider: 'openai', check_provider: 'anthropic', extract: 'reader', check: null, notes: [], calls }
	};
}

test('reported tokens include both providers, retries and interrupted answers', () => {
	const text = tokenSummary(result('failed', [
		{ step: 'extract', model: 'reader', usage: [{ input_tokens: 20, output_tokens: 4 }, { input_tokens: 20, output_tokens: 5 }] },
		{ step: 'check', model: 'checker', usage: [{ input_tokens: 3, output_tokens: 1 }, { input_tokens: 0, output_tokens: 0 }] }
	]));
	expect(text).toContain('43 input · 10 output · 53 total');
	expect(text).toContain('may still be billed');
});

test('no model call is distinct from a call with no counts', () => {
	expect(tokenSummary(result('entries'))).toBe('No model answers were requested.');
	const call: ModelCall = { step: 'extract', model: 'reader', usage: [] };
	expect(tokenSummary(result('failed', [call]))).toBe('No token counts were reported.');
});

test('completed counts and partial counts have different billing caveats', () => {
	const call: ModelCall = { step: 'extract', model: 'reader', usage: [{ input_tokens: 20, output_tokens: 5 }] };
	expect(tokenSummary(result('failed', [call]))).toContain('interrupted answer');
	expect(tokenSummary(result('entries', [call]))).toBe('Reported tokens · 20 input · 5 output · 25 total.');
});
