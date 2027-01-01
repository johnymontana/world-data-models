#!/usr/bin/env node
// Run the shared intake in a real browser.
//
//   node pipeline/intake/check-browser.mjs          no network
//   node pipeline/intake/check-browser.mjs --live   also ask providers and registries
//
// Serves the modules as plain static files and, in headless Chromium, runs
// whole intakes of an invented article, with the provider clients reading
// recorded streams: each provider alone, and each with the other one checking.
// The entries must be the ones Node makes, byte for byte.
//
// --live sends each provider one request without a key, from Node and from the
// page. It shows that the address is right, that an error has the documented
// shape, and that a page may read the answer. It cannot show that a call works.
// It also lets the page look two DOIs up at the three registries.
//
// Playwright and Chromium are expected to be installed globally; they are not
// dependencies.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../knowledge/tree.mjs';
import { USER_AGENT } from './lib/host.mjs';

const live = process.argv.includes('--live');

function loadPlaywright() {
	const require = createRequire(import.meta.url);
	try {
		return require('playwright');
	} catch {
		const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout.trim();
		return createRequire(pathToFileURL(join(root, 'noop.js')))('./playwright');
	}
}

/** Runs in Node and in the page: everything it needs, it imports. */
async function smoke(base) {
	const core = await import(`${base}/intake/core/index.mjs`);
	const { formatEntry } = await import(`${base}/knowledge/core/index.mjs`);
	const cases = await import(`${base}/intake/test/cases.mjs`);
	const streams = await import(`${base}/intake/test/streams.mjs`);
	const out = {};
	const claim = JSON.stringify({ claims: [cases.modelClaim()], outputs: [], follow_up: [] });
	const verdict = JSON.stringify({ verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] });
	const write = { anthropic: streams.anthropicStream, openai: streams.openaiStream };
	// One provider for both steps, then one that extracts and another that checks.
	for (const names of [['anthropic'], ['openai'], ['anthropic', 'openai'], ['openai', 'anthropic']]) {
		const name = names.join('+');
		const answers = [claim, verdict];
		const clients = names.map((provider) => core.createProvider({
			provider, key: 'sk-test-0123456789', browser: true,
			fetch: async (url) => (url.endsWith('/models') || url.includes('/models?') ? Response.json(streams.lists[provider]) : streams.stream(write[provider](answers.shift())))
		}));
		const provider = clients.length > 1 ? core.crossProvider(...clients) : clients[0];
		for (const [format, page] of [['html', cases.articleHtml()], ['jats', cases.articleXml()]]) {
			if (format === 'jats') answers.push(claim.replace(' from invented data', ''), verdict);
			const host = cases.fakeHost({ pages: { 'https://journal.example.net/new-study': page } });
			const result = await core.runIntake(cases.DOI, { known: cases.known(), host, provider, local: { library: [] } });
			out[`${name} ${format}`] = { status: result.status, error: result.error?.message, format: result.text?.format, entries: (result.entries ?? []).map(formatEntry), provenance: result.provenance, report: core.reportMarkdown(result) };
		}
	}
	out.hostile = cases.hostileDois.filter((doi) => {
		try {
			return Boolean(core.readDoi(doi));
		} catch (error) {
			return error.code !== 'bad-doi';
		}
	}).length;
	return out;
}

/** One request through the real client, with the key taken out before it leaves. */
async function askWithoutKey([base, provider, browser]) {
	const { createProvider, MODELS } = await import(`${base}/intake/core/index.mjs`);
	const seen = {};
	const send = async (url, { headers, ...init }) => {
		const { 'x-api-key': _, authorization: __, ...rest } = headers;
		const response = await fetch(url, { ...init, headers: { ...rest, ...(!browser && { 'user-agent': globalThis.intakeAgent }) } });
		Object.assign(seen, { url, status: response.status, body: await response.clone().json() });
		return response;
	};
	const client = createProvider({ provider, key: 'taken-out-before-sending', fetch: send, browser });
	const request = { model: MODELS[provider].check.fallback, system: 'Answer.', prompt: 'Hello', schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, schemaName: 'empty', maxTokens: 16, effort: 'low' };
	const code = await client.call(request).then(() => 'answered', (error) => error.code);
	return { ...seen, code };
}

const server = createServer((request, response) => {
	const path = new URL(request.url, 'http://localhost').pathname;
	if (path === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>paper intake</title>');
	if (!/^\/(?:knowledge|intake)\/(?:core|test)\/[a-z]+\.mjs$/.test(path)) return response.writeHead(404).end();
	return response.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(join(repoRoot, path)));
});
await new Promise((resolve) => server.listen(0, 'localhost', resolve));
const site = `http://localhost:${server.address().port}`;
const files = pathToFileURL(repoRoot).href.replace(/\/$/, '');

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
	if (!ok) failed = true;
};
let browser;
try {
	const through = live && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost' } } : {};
	browser = await loadPlaywright().chromium.launch(through);
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(`${site}/`);
	const [there, here] = [await page.evaluate(smoke, site), await smoke(files)];
	check('the modules load without a bundler and without errors', errors.length === 0, errors.join('; '));
	check('hostile DOIs are turned away', there.hostile === 0);
	for (const name of Object.keys(here).filter((key) => key !== 'hostile')) {
		check(`${name}: an invented article becomes entries`, there[name].status === 'entries' && there[name].entries.length === 2 && there[name].format === name.split(' ')[1], there[name].error);
		check(`${name}: entries, provenance and report are those Node makes`, JSON.stringify(there[name]) === JSON.stringify(here[name]));
	}
	if (live) {
		globalThis.intakeAgent = USER_AGENT;
		for (const provider of ['anthropic', 'openai']) {
			for (const [where, answer] of [['Node', await askWithoutKey([files, provider, false])], ['Chromium', await page.evaluate(askWithoutKey, [site, provider, true])]]) {
				check(`${provider} from ${where}, without a key`, answer.status === 401 && typeof answer.body?.error?.message === 'string' && answer.code === 'bad-key', `${answer.url} gave ${answer.status}, ${JSON.stringify(answer.body)?.slice(0, 300)}, understood as ${answer.code}`);
			}
			// What a browser asks before it sends a key. The names of the headers, no key.
			const url = { anthropic: 'https://api.anthropic.com/v1/messages', openai: 'https://api.openai.com/v1/responses' }[provider];
			const names = { anthropic: 'x-api-key,anthropic-version,anthropic-dangerous-direct-browser-access,content-type', openai: 'authorization,content-type' }[provider];
			const response = await fetch(url, { method: 'OPTIONS', headers: { 'user-agent': USER_AGENT, origin: 'https://example.org', 'access-control-request-method': 'POST', 'access-control-request-headers': names } });
			const allowed = (response.headers.get('access-control-allow-headers') ?? '').toLowerCase();
			check(`${provider} lets a page send the headers of a call`, response.ok && Boolean(response.headers.get('access-control-allow-origin')) && (allowed === '*' ? provider === 'anthropic' : names.split(',').every((name) => allowed.includes(name))), `${response.status}, allow-origin ${response.headers.get('access-control-allow-origin')}, allow-headers ${allowed}, exposes ${response.headers.get('access-control-expose-headers')}`);
		}
	}
	if (live) {
		const read = await page.evaluate(async (base) => {
			const { REGISTRIES } = await import(`${base}/intake/core/index.mjs`);
			const ask = (url) => fetch(url).then(async (response) => `${response.status} ${typeof (await response.json())}`, (error) => String(error));
			return { Crossref: await ask(REGISTRIES.crossref('10.5194/essd-18-3889-2026')), OpenAlex: await ask(REGISTRIES.openalex('10.5194/essd-18-3889-2026')), DataCite: await ask(REGISTRIES.datacite('10.48550/arxiv.2507.15767')) };
		}, site);
		for (const [name, answer] of Object.entries(read)) check(`a page may read ${name}`, answer === '200 object', answer);
	}
	console.log(await page.evaluate(() => navigator.userAgent));
} finally {
	await browser?.close();
	server.close();
}
process.exitCode = failed ? 1 : 0;
