// Answers of the two providers, in the shapes their documentation shows. The
// contents are invented. The pages are listed in docs/features/paper-intake.md.

const body = (events) => events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');

/** A body sent in pieces that break events and characters apart. */
export function stream(text, { size = 7, status = 200, headers = {} } = {}) {
	const bytes = new TextEncoder().encode(text);
	let at = 0;
	return new Response(new ReadableStream({
		pull(controller) {
			if (at >= bytes.length) return controller.close();
			controller.enqueue(bytes.slice(at, (at += size)));
		}
	}), { status, headers: { 'content-type': 'text/event-stream', ...headers } });
}
export const failure = (status, error, headers) => Response.json({ type: 'error', error, request_id: 'req_1' }, { status, headers });

export function anthropicStream(text, { stop = 'end_turn', model = 'claude-test', end = true } = {}) {
	const half = Math.ceil(text.length / 2);
	return body([
		{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model, stop_reason: null, usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 1 } } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'not part of the answer' } },
		{ type: 'content_block_stop', index: 0 },
		{ type: 'ping' },
		{ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, half) } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(half) } },
		{ type: 'content_block_stop', index: 1 },
		...(end ? [{ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 42 } }, { type: 'message_stop' }] : [])
	]);
}
export const anthropicError = (type, message) => body([{ type: 'message_start', message: { model: 'claude-test', usage: {} } }, { type: 'error', error: { type, message } }]);

export function openaiStream(text, { type = 'response.completed', status = 'completed', content = [{ type: 'output_text', text, annotations: [] }], model = 'gpt-test', ...more } = {}) {
	return body([
		{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } },
		{ type: 'response.output_text.delta', item_id: 'msg_1', delta: text },
		{ type, response: { id: 'resp_1', object: 'response', status, model, output: [{ type: 'reasoning', summary: [] }, { type: 'message', role: 'assistant', content }], usage: { input_tokens: 120, output_tokens: 42 }, ...more } }
	]);
}

export const lists = {
	anthropic: { data: [{ type: 'model', id: 'claude-opus-5-5' }, { type: 'model', id: 'claude-opus-5-10' }, { type: 'model', id: 'claude-sonnet-5-6' }, { type: 'model', id: 'claude-opus-9-9', capabilities: { structured_outputs: { supported: false } } }], has_more: false, last_id: 'x' },
	openai: { object: 'list', data: [{ id: 'gpt-6.3-astra', object: 'model' }, { id: 'gpt-6.10-sol', object: 'model' }, { id: 'gpt-7.0-astra', object: 'model', shutdown_date: 1 }] }
};
