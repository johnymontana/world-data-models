// Browser and Node read the same registry records, model lists and replies.
// As in intake/test/cases.mjs, this paper and all its numbers are invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REGISTRIES, createProvider, crossProvider, runIntake } from '../../../intake/core/index.mjs';
import { DOI, TITLE, crossref, modelClaim } from '../../../intake/test/cases.mjs';
import { anthropicStream, lists, openaiStream } from '../../../intake/test/streams.mjs';
import retracted from '../../../intake/test/fixtures/crossref-retracted.json' with { type: 'json' };
import withdrawn from '../../../intake/test/fixtures/openalex-retracted.json' with { type: 'json' };
import preprint from '../../../intake/test/fixtures/datacite-preprint.json' with { type: 'json' };

export { DOI, TITLE };
export const RETRACTED = retracted.message.DOI;
export const PREPRINT = preprint.data.attributes.doi;
export const KEYS = { anthropic: 'marker-for-anthropic-101', openai: 'marker-for-openai-202' };
const providers = { 'https://api.anthropic.com': 'anthropic', 'https://api.openai.com': 'openai' };
export const liveOrigins = [...Object.values(REGISTRIES).map((url) => new URL(url(DOI)).origin), ...Object.keys(providers)];

const main = modelClaim();
const clouds = 'Without clouds the estimated sensitivity rises to 4.6 K';
const control = 'The control run cools by 0.5 K';
const abstract = `${main.snippet} per doubling of CO2, where brackets give the likely range. ${clouds}. ${control}.`;
const start = `<html><head><title>${TITLE}</title></head><body><article><h1>${TITLE}</h1><h2>Results</h2><p>${abstract}</p><h2>Methods</h2><p>`;
const end = '</p></article></body></html>';
export const FULL_TEXT = start.padEnd(120_000 - end.length, 'This part only brings the invented paper up to the length of the dry run. ') + end;

const records = new Map([
	[REGISTRIES.crossref(DOI), crossref({ abstract })],
	[REGISTRIES.openalex(DOI), null],
	[REGISTRIES.crossref(RETRACTED), retracted],
	[REGISTRIES.openalex(RETRACTED), withdrawn],
	[REGISTRIES.crossref(PREPRINT), null],
	[REGISTRIES.datacite(PREPRINT), preprint],
	[REGISTRIES.openalex(PREPRINT), null]
]);

const claim = { ...main, paragraph: 1, about: ['equilibrium-climate-sensitivity'] };
const answers = {
	extract: JSON.stringify({
		claims: [
			{ ...claim, quantity: { ...claim.quantity, conditions: 'per doubling of CO2' }, same_quantity_as: ['ar6-ecs'] },
			{ ...claim, snippet: clouds, statement: 'The study without clouds gives 4.6 K.', quantity: { ...claim.quantity, value: 4.6, ranges: [], conditions: 'without clouds' } },
			{ ...claim, snippet: control, statement: 'The control run warms by 0.5 K.', quantity: { ...claim.quantity, value: 0.5, ranges: [] } }
		],
		outputs: [], follow_up: []
	}),
	check: JSON.stringify({ verdicts: [
		{ claim: 1, verdict: 'yes', difference: null },
		{ claim: 2, verdict: 'yes', difference: null },
		{ claim: 3, verdict: 'no', difference: 'The control run cools.' }
	] })
};

function reply(url, method, body) {
	if (method === 'GET' && records.has(url)) {
		const record = records.get(url);
		return { step: 'registry', response: record ? Response.json(record) : new Response(null, { status: 404 }) };
	}
	const { origin, pathname } = new URL(url);
	const provider = providers[origin];
	assert.ok(provider, 'Unexpected registry or origin');
	if (method === 'GET' && pathname === '/v1/models') return { step: 'list', provider, response: Response.json(lists[provider]) };
	const anthropic = provider === 'anthropic';
	assert.ok(method === 'POST' && pathname === (anthropic ? '/v1/messages' : '/v1/responses'), 'Unexpected provider endpoint');
	const payload = JSON.parse(body);
	const { schema } = anthropic ? payload.output_config.format : payload.text.format;
	const step = schema.properties.verdicts ? 'check' : 'extract';
	const stream = anthropic ? anthropicStream : openaiStream;
	return { step, provider, response: new Response(stream(answers[step]), { headers: { 'content-type': 'text/event-stream' } }) };
}

/** Use the same reference pack as the page. The only text available is the one supplied or the abstract. */
export async function nodeImport({ extract, check = extract, text, now = new Date().toISOString(), library = [], replaces = [], reference }) {
	const { entries, retired } = reference ?? JSON.parse(readFileSync(new URL('../../static/knowledge-entries/entries.json', import.meta.url), 'utf8'));
	const fetch = async (url, init) => reply(url, init.method ?? 'GET', init.body).response;
	const client = (provider) => createProvider({ provider, key: KEYS[provider], fetch });
	return runIntake(DOI, {
		known: [...entries, ...library], retired: retired.map((item) => item.id), local: { library, replaces },
		host: { fetch, now: () => now }, confirm: async () => true, text: text && { text },
		provider: extract === check ? client(extract) : crossProvider(client(extract), client(check))
	});
}

/** Install before opening the page so even a request at startup is counted. */
export async function stubIntake(context, appUrl) {
	const app = new URL(appUrl).origin;
	const requests = [];
	const problems = [];
	let holdNext = false;
	await context.route('**/*', async (route) => {
		const request = route.request();
		const url = request.url();
		const { origin } = new URL(url);
		const provider = providers[origin];
		const headers = await request.allHeaders();
		const body = request.postData();
		const key = provider === 'anthropic' ? 'x-api-key' : 'authorization';
		if (provider) {
			const expected = provider === 'anthropic' ? KEYS.anthropic : `Bearer ${KEYS.openai}`;
			if (headers[key] !== expected) problems.push(`Wrong key for ${provider}`);
			delete headers[key];
			if (provider === 'anthropic' && headers['anthropic-dangerous-direct-browser-access'] !== 'true') problems.push('Missing direct access header');
		}
		const rest = JSON.stringify([url, headers, body]);
		if (Object.values(KEYS).some((marker) => rest.includes(marker))) {
			problems.push('A key was sent outside its provider’s authentication header');
			return route.abort();
		}
		if (origin === app) return route.fallback();
		try {
			const { step, response } = reply(url, request.method(), body);
			requests.push({ origin, provider, step });
			if (holdNext && step === 'extract') {
				holdNext = false;
				return; // Only the browser can end this request.
			}
			await route.fulfill({ status: response.status, headers: { 'access-control-allow-origin': app, ...Object.fromEntries(response.headers) }, body: await response.text() });
		} catch {
			problems.push('Unexpected request outside the app');
			await route.abort();
		}
	});
	return {
		requests,
		verify: () => assert.deepEqual(problems, []),
		hold() {
			holdNext = true;
			const started = context.waitForEvent('request', { predicate: (r) => r.method() === 'POST' && providers[new URL(r.url()).origin], timeout: 10_000 });
			return {
				started,
				get aborted() {
					return started.then(async (request) => {
						if (!request.failure()) await context.waitForEvent('requestfailed', { predicate: (r) => r === request, timeout: 5_000 });
						assert.match(request.failure().errorText, /ERR_ABORTED/);
					});
				}
			};
		}
	};
}

/** Visit a quiet page in the same tab first. This releases OPFS locks and preserves sessionStorage. */
export async function checkStorage(page) {
	const markers = Object.values(KEYS);
	const cookies = JSON.stringify(await page.context().cookies()); // Includes HttpOnly cookies.
	assert.ok(!markers.some((marker) => cookies.includes(marker)), 'A provider key appeared in cookies');
	const found = await page.evaluate(async (keys) => {
		const contains = (text) => keys.some((key) => text.includes(key));
		if (contains(location.href)) return 'the address';
		if (contains(document.documentElement.outerHTML)) return 'the HTML';
		for (const [name, storage] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]]) {
			for (let i = 0; i < storage.length; i++) {
				const key = storage.key(i);
				if (contains(key) || contains(storage.getItem(key))) return name;
			}
		}

		// Look for the ASCII markers byte for byte, including UTF-16 in either byte order.
		const patterns = keys.flatMap((key) => [key, [...key].join('\0')]).map((text) => new TextEncoder().encode(text));
		function binary(buffer) {
			const bytes = new Uint8Array(buffer);
			return patterns.some((pattern) => {
				for (let i = bytes.indexOf(pattern[0]); i !== -1; i = bytes.indexOf(pattern[0], i + 1)) {
					if (pattern.every((byte, j) => bytes[i + j] === byte)) return true;
				}
				return false;
			});
		}
		async function inDirectory(directory) {
			for await (const [name, handle] of directory.entries()) {
				if (contains(name)) return true;
				if (handle.kind === 'directory' ? await inDirectory(handle) : binary(await (await handle.getFile()).arrayBuffer())) return true;
			}
			return false;
		}
		if (await inDirectory(await navigator.storage.getDirectory())) return 'private file storage';

		// IndexedDB can hold binary keys, files, maps and cyclic objects.
		const seen = new WeakSet();
		async function stored(value) {
			if (typeof value === 'string' || value instanceof String) return contains(String(value));
			if (!value || typeof value !== 'object' || seen.has(value)) return false;
			seen.add(value);
			if (value instanceof Blob) return contains(value.name ?? '') || contains(value.type) || binary(await value.arrayBuffer());
			if (ArrayBuffer.isView(value)) return binary(value.buffer);
			if (value instanceof ArrayBuffer) return binary(value);
			if (value instanceof Map || value instanceof Set) return stored([...value]);
			if (value instanceof RegExp) return contains(value.source);
			for (const key of Object.getOwnPropertyNames(value)) {
				if (contains(key) || await stored(value[key])) return true;
			}
			return false;
		}
		const read = (request) => new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		for (const { name } of await indexedDB.databases()) {
			if (contains(name)) return 'an IndexedDB database name';
			const db = await read(indexedDB.open(name));
			try {
				for (const table of db.objectStoreNames) {
					const store = db.transaction(table).objectStore(table);
					const indexes = Array.from(store.indexNames, (id) => [id, store.index(id).keyPath]);
					const records = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
					if (await stored([table, store.keyPath, indexes, records])) return 'IndexedDB';
				}
			} finally {
				db.close();
			}
		}
		return null;
	}, markers).catch(() => { throw new Error('Could not inspect all browser storage'); });
	if (found) throw new Error(`A provider key appeared in ${found}`);
}
