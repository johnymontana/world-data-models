import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import type { Fetch, IntakeResult } from '../../../../intake/core/index.mjs';
import { workerApi, type Start, type WorkerOut } from './worker-api';

// The synthetic registry records, claims and provider streams used by the core.
const fixtures = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), '../intake/test', name)).href);
const { crossref, DOI, known, modelClaim, TITLE } = await fixtures('cases.mjs');
const { anthropicStream, lists, openaiStream, stream } = await fixtures('streams.mjs');

const keys = { openai: 'marker-one', anthropic: 'marker-two' };
const draft = '10.1234/draft';
const claim = modelClaim({ paragraph: 1 });
const extract = JSON.stringify({ claims: [claim], outputs: [], follow_up: [] });
const check = JSON.stringify({ verdicts: [{ claim: 1, verdict: 'yes', difference: null }] });

const recorded: Fetch = async (url) => {
	const { hostname, pathname } = new URL(url);
	if (hostname === 'api.crossref.org') {
		const preprint = decodeURIComponent(pathname).endsWith(draft);
		return Response.json(crossref({
			author: [{ name: 'Test Institute' }], abstract: claim.snippet,
			...(preprint && { DOI: draft, type: 'posted-content', subtype: 'preprint', relation: { 'is-preprint-of': [{ 'id-type': 'doi', id: DOI }] } })
		}));
	}
	if (hostname === 'api.openalex.org') return new Response(null, { status: 404 });
	if (hostname === 'api.openai.com') return pathname === '/v1/models' ? Response.json(lists.openai) : stream(openaiStream(extract));
	if (hostname === 'api.anthropic.com') return pathname === '/v1/models' ? Response.json(lists.anthropic) : stream(anthropicStream(check));
	return new Response(null, { status: 403 });
};

function page(accept: boolean | null = true, request: Fetch = recorded) {
	const messages: WorkerOut[] = [];
	const calls = vi.fn(request);
	const send = workerApi((message) => {
		messages.push(message);
		if (message.type === 'confirm' && accept !== null) void send({ type: 'confirm', accept });
	}, calls);
	const start = (options: Partial<Start> = {}) => send({
		type: 'start', doi: DOI, keys, extract: 'openai', library: [], groups: {},
		reference: { entries: known(), retired: [] }, ...options
	});
	function result(): IntakeResult {
		const last = messages.at(-1);
		if (last?.type !== 'done') throw new Error('The worker did not finish');
		return last.result;
	}
	return { send, start, calls, messages, result };
}

test('only the registries before confirmation, then each provider with its own key', async () => {
	const { send, start, messages, calls, result } = page(null);
	await send({ type: 'confirm', accept: true }); // A stale confirmation does nothing.
	expect(calls).not.toHaveBeenCalled();
	const running = start();
	await vi.waitFor(() => expect(messages.at(-1)?.type).toBe('confirm'));
	expect(calls.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(['api.crossref.org', 'api.openalex.org']);
	await send({ type: 'confirm', accept: true });
	await running;
	expect(result().status).toBe('entries');
	expect(result().provenance).toMatchObject({ provider: 'openai', check_provider: 'anthropic', evidence_basis: 'abstract', check_result: 'passed' });
	expect(result().claims).toHaveLength(1);
	for (const [url, init] of calls.mock.calls) {
		const { hostname } = new URL(url);
		expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
		const headers = new Headers(init?.headers);
		expect(headers.get('authorization')).toBe(hostname === 'api.openai.com' ? `Bearer ${keys.openai}` : null);
		expect(headers.get('x-api-key')).toBe(hostname === 'api.anthropic.com' ? keys.anthropic : null);
		expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe(hostname === 'api.anthropic.com' ? 'true' : null);
		for (const key of Object.values(keys)) expect(url + init?.body + JSON.stringify(messages)).not.toContain(key);
	}
});

test('a malformed confirmation cannot change the kind or approve a source', async () => {
	const { start, result, calls } = page({ kind: 'assessment-report' } as unknown as boolean);
	await start();
	expect(result().error?.code).toBe('declined');
	expect(calls).toHaveBeenCalledTimes(2);
});

test.each(['api.crossref.org', 'api.openai.com'])('Stop aborts the request at %s without a retry or result', async (host) => {
	let signal: AbortSignal | undefined;
	const { send, start, calls, messages } = page(true, (url, init) => {
		if (new URL(url).hostname !== host) return recorded(url, init);
		return new Promise((_resolve, reject) => {
			signal = init!.signal!;
			signal.addEventListener('abort', () => reject(signal?.reason));
		});
	});
	const running = start();
	await vi.waitFor(() => expect(signal).toBeDefined());
	const count = calls.mock.calls.length;
	await send({ type: 'stop' });
	await running;
	expect(signal?.aborted).toBe(true);
	expect(calls).toHaveBeenCalledTimes(count);
	expect(messages.at(-1)).toEqual({ type: 'stopped' });
	expect(messages.some((message) => message.type === 'done')).toBe(false);
});

test.each(['model', 'error'])('an echoed key in a provider %s cannot reach the page', async (field) => {
	const { start, messages, result } = page(true, async (url, init) => {
		if (!url.endsWith('/responses')) return recorded(url, init);
		if (field === 'error') return Response.json({ error: { message: keys.anthropic } }, { status: 403 });
		return stream(openaiStream(extract, { model: keys.openai }));
	});
	await start();
	expect(result().error?.code).toBe(field === 'error' ? 'no-access' : 'bad-response');
	expect(result().entries).toBeUndefined();
	for (const key of Object.values(keys)) expect(JSON.stringify(messages)).not.toContain(key);
});

test('a key in the DOI or in the text is never forwarded', async () => {
	const doi = page();
	await doi.start({ doi: `10.1234/${keys.openai.toUpperCase()}` });
	expect(doi.calls).not.toHaveBeenCalled();
	expect(doi.messages.at(-1)).toEqual({ type: 'failed' });
	const supplied = page();
	await supplied.start({ text: { text: `${TITLE}\n\n${keys.anthropic}` } });
	expect(supplied.messages.at(-1)).toEqual({ type: 'failed' });
	for (const [url, init] of supplied.calls.mock.calls) expect(url + init?.body).not.toContain(keys.anthropic);
});

test('files are read in the worker and the core reports the version doubt before any call to a model', async () => {
	const { start, messages, result, calls } = page(false);
	await start({ file: new File([TITLE], 'paper.txt') });
	const found = messages.find((message) => message.type === 'confirm');
	expect(found?.doubts).toContainEqual(expect.stringContaining('does not name its DOI'));
	expect(result().error?.code).toBe('declined');
	expect(calls).toHaveBeenCalledTimes(2);
});

test('a bad key and a PDF both stop before a request', async () => {
	const invalid = page();
	await invalid.start({ keys: { openai: 'invalid key' } });
	expect(invalid.result().error?.code).toBe('bad-key');
	expect(invalid.calls).not.toHaveBeenCalled();
	const pdf = page();
	await pdf.start({ file: new File(['%PDF-'], 'paper.txt') });
	expect(pdf.result().error?.code).toBe('wrong-text');
	expect(pdf.calls).not.toHaveBeenCalled();
});

test('a local paper can be replaced with consent, even when reached through a preprint', async () => {
	const first = page();
	await first.start();
	const library = first.result().entries!;
	const id = first.result().provenance!.source_id;
	const groups = { [id]: library.map((entry) => entry.id) };
	const declined = page(false);
	await declined.start({ doi: `https://doi.org/${DOI.toUpperCase()}`, library, groups });
	expect(declined.messages.find((message) => message.type === 'confirm')?.replaces).toBe(id);
	expect(declined.result().error?.code).toBe('declined');
	const again = page();
	await again.start({ doi: draft, library, groups });
	expect(again.messages.find((message) => message.type === 'confirm')?.replaces).toBe(id);
	expect(again.result().provenance?.source_id).toBe(id);
	expect(again.result().entries).toEqual(expect.arrayContaining(library));
	expect(again.calls.mock.calls.filter(([url]) => url.startsWith('https://api.crossref.org/'))).toHaveLength(2);
	const shared = page();
	await shared.start({ library, groups, reference: { entries: library, retired: [] } });
	expect(shared.result().status).toBe('known');
	expect(shared.calls).not.toHaveBeenCalled();
});

test('a preprint and its article belong to the import of the version that was read', async () => {
	const text = { text: `${TITLE}\n\n${draft}\n\n${claim.snippet}` };
	const first = page();
	await first.start({ doi: draft, text });
	const library = first.result().entries!;
	const id = first.result().provenance!.source_id;
	expect(id).toBeDefined();
	expect(id).not.toBe(first.result().source_id);
	const groups = { [id]: library.map((entry) => entry.id) };
	const again = page();
	await again.start({ doi: draft, text, library, groups });
	expect(again.result().provenance?.source_id).toBe(id);
	const changed = page();
	await changed.start({ doi: DOI, library, groups });
	expect(changed.result().error?.code).toBe('not-valid');
	expect(changed.result().entries).toBeUndefined();
	expect(changed.calls).toHaveBeenCalledTimes(2);
});

test('neither retired ids nor shared ids can be reclaimed by a local import', async () => {
	const first = page();
	await first.start();
	const library = first.result().entries!;
	const id = first.result().provenance!.source_id;
	const groups = { [id]: library.map((entry) => entry.id) };
	const reference = { entries: known(), retired: [{ entry: { id } }] };
	const retired = page();
	await retired.start({ reference });
	expect(retired.result().status).toBe('entries');
	expect(retired.result().provenance?.source_id).not.toBe(id);
	const blocked = page();
	await blocked.start({ reference, library, groups });
	expect(blocked.result().error?.code).toBe('not-valid');
	expect(blocked.calls).not.toHaveBeenCalled();
	const collision = page();
	await collision.start({
		library, groups,
		reference: { entries: [{ format: 1, type: 'Concept', id, name: 'Already taken' }], retired: [] }
	});
	expect(collision.result().error?.code).toBe('not-valid');
	expect(collision.calls).not.toHaveBeenCalled();
});

test('changed registry metadata does not silently create a second import', async () => {
	const first = page();
	await first.start();
	const library = first.result().entries!;
	const id = first.result().provenance!.source_id;
	const changed = page(true, async (url, init) => {
		if (url.startsWith('https://api.crossref.org/')) {
			return Response.json(crossref({ author: [{ name: 'Updated Institute' }], abstract: claim.snippet }));
		}
		return recorded(url, init);
	});
	await changed.start({ library, groups: { [id]: library.map((entry) => entry.id) } });
	expect(changed.result().error?.code).toBe('not-valid');
	expect(changed.result().entries).toBeUndefined();
	expect(changed.result().models?.calls).toHaveLength(2);
});
