import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DOI, articleHtml, fakeHost, modelClaim } from '../../../intake/test/cases.mjs';
import { anthropicStream, lists, openaiStream, stream } from '../../../intake/test/streams.mjs';
import { repoRoot } from '../../knowledge/tree.mjs';
import { main } from '../intake.mjs';
import { fileProvider, nodeHost, pdfToText, userAgent } from '../lib/host.mjs';

const base = mkdtempSync(join(tmpdir(), 'intake-test-'));
after(() => rmSync(base, { recursive: true }));
let count = 0;
const fresh = () => join(base, `out-${++count}`);
const KEY = 'sk-ant-test-0123456789';
/** Entries of the real graph are what the command offers. */
const claim = () => modelClaim({ about: ['equilibrium-climate-sensitivity'] });
const command = async (argv, { host = fakeHost(), env = {} } = {}) => {
	const lines = [];
	const code = await main(argv, { host, env, print: (line) => lines.push(line) });
	return { code, lines };
};
const read = (out, name = 'result.json') => JSON.parse(readFileSync(join(out, name), 'utf8'));

test('the file provider asks, waits and goes on with the answer', async () => {
	const out = fresh();
	const argv = [DOI, '--out', out, '--provider', 'file'];
	assert.equal((await command(argv)).code, 4);
	const model = join(out, 'model');
	const answer = (step, value) => writeFileSync(join(model, readdirSync(model).find((name) => name.startsWith(step)).replace('.prompt.md', '.answer.json')), JSON.stringify(value));
	assert.equal(read(out).status, 'waiting');
	assert.ok(!existsSync(join(out, 'entries')));
	answer('extract', { claims: [claim()], outputs: [], follow_up: [] });
	assert.equal((await command(argv)).code, 4);
	answer('check', { verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] });
	assert.equal((await command(argv)).code, 0);
	assert.deepEqual(readdirSync(join(out, 'entries')).sort(), ['claims', 'sources']);
	assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /New entries are proposed/);
	// A later run that proposes nothing does not leave the old entries behind.
	assert.equal((await command([...argv, '--dry-run'])).code, 0);
	assert.ok(!existsSync(join(out, 'entries')));
});

test('an answer to another prompt is not used, nor one that is no file', async () => {
	const dir = fresh();
	const provider = fileProvider(dir);
	const ask = (prompt) => provider.call({ step: 'check', system: 's', prompt, schema: {} });
	await assert.rejects(ask('one'), (error) => error.code === 'waiting-for-answer');
	const [name] = readdirSync(dir);
	writeFileSync(join(dir, name.replace('.prompt.md', '.answer.json')), '{}');
	assert.equal((await ask('one')).text, '{}');
	await assert.rejects(ask('two'), (error) => error.code === 'waiting-for-answer');
	const other = readdirSync(dir).find((item) => item.endsWith('.prompt.md') && item !== name);
	symlinkSync('/etc/hostname', join(dir, other.replace('.prompt.md', '.answer.json')));
	await assert.rejects(ask('two'), (error) => error.code === 'model-output');
});

test('with a provider, the key goes to the provider and into no file or line', async () => {
	const out = fresh();
	const sent = [];
	const answers = [{ claims: [claim()], outputs: [], follow_up: [] }, { verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] }];
	const host = fakeHost({ providerFetch: async (url, init) => (sent.push({ url, init }), url.includes('/models') ? Response.json(lists.anthropic) : stream(anthropicStream(JSON.stringify(answers.shift())), { size: 50 })) });
	const { code, lines } = await command([DOI, '--out', out, '--provider', 'anthropic'], { host, env: { ANTHROPIC_API_KEY: KEY } });
	assert.equal(code, 0, lines.join('\n'));
	assert.deepEqual(sent.map(({ url }) => new URL(url).pathname), ['/v1/models', '/v1/messages', '/v1/messages']);
	assert.ok(sent.every(({ init }) => init.headers['x-api-key'] === KEY));
	assert.ok(host.asked.every((url) => !url.includes('anthropic')));
	for (const text of [lines.join('\n'), readFileSync(join(out, 'report.md'), 'utf8'), readFileSync(join(out, 'result.json'), 'utf8')]) assert.ok(!text.includes(KEY));
	assert.deepEqual([read(out).models.extract, read(out).provenance.provider], ['claude-test', 'anthropic']);
});

test('with --check-provider, one provider extracts and the other checks, each with its own key', async () => {
	const out = fresh();
	const env = { ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: 'sk-proj-test-9876543210' };
	const sent = [];
	const host = fakeHost({ providerFetch: async (url, init) => {
		sent.push(`${init.method} ${new URL(url).host} ${init.headers['x-api-key'] ?? init.headers.authorization}`);
		if (url.includes('/models')) return Response.json(url.includes('openai') ? lists.openai : lists.anthropic);
		return url.includes('openai') ? stream(openaiStream(JSON.stringify({ claims: [claim()], outputs: [], follow_up: [] }))) : stream(anthropicStream(JSON.stringify({ verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] })));
	} });
	const argv = [DOI, '--out', out, '--provider', 'openai', '--check-provider', 'anthropic'];
	const { code, lines } = await command(argv, { host, env });
	assert.equal(code, 0, lines.join('\n'));
	const [openai, anthropic] = [`api.openai.com Bearer ${env.OPENAI_API_KEY}`, `api.anthropic.com ${KEY}`];
	assert.deepEqual(sent, [`GET ${openai}`, `GET ${anthropic}`, `POST ${openai}`, `POST ${anthropic}`]);
	const { provenance } = read(out);
	assert.deepEqual([provenance.provider, provenance.model, provenance.check_provider, provenance.check_model], ['openai', 'gpt-test', 'anthropic', 'claude-test']);
	const report = readFileSync(join(out, 'report.md'), 'utf8');
	assert.match(report, /Provider of the extraction: openai\. Provider of the check: anthropic/);
	for (const text of [lines.join('\n'), report, readFileSync(join(out, 'result.json'), 'utf8')]) for (const key of Object.values(env)) assert.ok(!text.includes(key));
	// Both keys are needed, and the message names the variable that is missing.
	for (const name of Object.keys(env)) {
		const before = sent.length;
		await assert.rejects(command(argv, { host, env: { ...env, [name]: undefined } }), (error) => error.message.includes(name));
		assert.equal(sent.length, before);
	}
	// A dry run needs none.
	assert.equal((await command([...argv, '--dry-run'])).code, 0);
});

test('exit codes', async () => {
	const code = async (doi, host, ...more) => (await command([doi, '--out', fresh(), ...more], { host })).code;
	assert.equal(await code(DOI), 0);
	assert.equal(await code('10.5281/zenodo.10566813'), 3);
	assert.equal(await code(DOI, fakeHost({ records: {} })), 1);
	assert.equal(await code('10.1234/$(id)'), 2);
	assert.equal(await code('10.1234/a\nb'), 2);
});

test('a wrong call says so before anything is asked', async () => {
	const strange = fresh();
	mkdirSync(strange);
	writeFileSync(join(strange, 'thesis.md'), 'Mine.');
	for (const argv of [[], [DOI], ['--out', fresh()], [DOI, DOI, '--out', fresh()], [DOI, '--out', fresh(), '--provider', 'other'], [DOI, '--out', fresh(), '--provider', 'constructor'], [DOI, '--out', fresh(), '--provider', 'openai'], [DOI, '--out', fresh(), '--key', KEY],
		[DOI, '--out', repoRoot], [DOI, '--out', join(repoRoot, 'knowledge')], [DOI, '--out', strange], [DOI, '--out', fresh(), '--text', join(base, 'none.xml')], [DOI, '--out', fresh(), '--provider', 'file', '--check-model', 'a b'],
		[DOI, '--out', fresh(), '--check-provider', 'openai'], [DOI, '--out', fresh(), '--provider', 'file', '--check-provider', 'openai'], ...['file', 'other', 'constructor'].map((name) => [DOI, '--out', fresh(), '--provider', 'openai', '--check-provider', name, '--dry-run']),
		[DOI, '--out', fresh(), '--provider', 'openai', '--check-provider', 'anthropic', '--no-check', '--dry-run']]) {
		const host = fakeHost();
		await assert.rejects(command(argv, { host }), (error) => !error.message.includes(KEY), JSON.stringify(argv));
		assert.deepEqual(host.asked, []);
	}
	assert.deepEqual(readdirSync(strange), ['thesis.md']);
});

test('a text of one\'s own is read in place of the web', async () => {
	const file = join(base, 'paper.html');
	writeFileSync(file, articleHtml());
	const host = fakeHost({ pages: {} });
	const out = fresh();
	assert.equal((await command([DOI, '--out', out, '--text', file, '--dry-run'], { host })).code, 0);
	assert.deepEqual([read(out).text.supplied, read(out).text.evidence_basis], [true, 'full-text']);
	assert.ok(host.asked.every((url) => !url.includes('journal')));
	writeFileSync(file, '<p>Something else</p>');
	assert.equal((await command([DOI, '--out', fresh(), '--text', file], { host })).code, 1);
});

test('the program that reads a PDF is not told the keys', { skip: process.platform === 'win32' }, async () => {
	const dir = fresh();
	mkdirSync(dir);
	writeFileSync(join(dir, 'pdftotext'), '#!/bin/sh\ncat > /dev/null\nenv\n');
	chmodSync(join(dir, 'pdftotext'), 0o755);
	const before = { PATH: process.env.PATH, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
	Object.assign(process.env, { PATH: `${dir}:${before.PATH}`, ANTHROPIC_API_KEY: KEY });
	try {
		const seen = await pdfToText(new Uint8Array([37]));
		assert.match(seen, /^PATH=/m);
		assert.doesNotMatch(seen, /KEY|TOKEN|SECRET/i);
	} finally {
		process.env.PATH = before.PATH;
		if (before.ANTHROPIC_API_KEY === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = before.ANTHROPIC_API_KEY;
	}
});

test('the command runs as a program', () => {
	const run = spawnSync(process.execPath, [join(repoRoot, 'pipeline/intake/intake.mjs'), '10.1234/`id`', '--out', fresh()], { encoding: 'utf8' });
	assert.equal(run.status, 2, run.stderr);
	assert.match(run.stdout, /failed/);
});

/** Pages and redirects by address; every request is kept. */
function web(pages) {
	const sent = [];
	return { sent, fetch: async (url, init) => {
		sent.push({ url, agent: init.headers['user-agent'] });
		const page = pages[url] ?? 404;
		return typeof page === 'number' ? new Response(null, { status: page }) : page.to ? new Response(null, { status: 302, headers: { location: page.to } }) : new Response(page, { headers: { 'content-type': 'text/html' } });
	} };
}
const at = async (pages, url, more) => {
	const site = web(pages);
	return { ...(await nodeHost({ fetch: site.fetch, sleep: async () => {}, ...more }).readUrl(url)), urls: site.sent.map((request) => request.url), agents: new Set(site.sent.map((request) => request.agent)) };
};

test('the host asks robots.txt first, on every site it is sent to', async () => {
	const A = 'https://a.example.net';
	const B = 'https://b.example.net';
	const good = await at({ [`${A}/x`]: { to: `${B}/y` }, [`${B}/y`]: 'page' }, `${A}/x`);
	assert.deepEqual([good.url, good.urls], [`${B}/y`, [`${A}/robots.txt`, `${A}/x`, `${B}/robots.txt`, `${B}/y`]]);
	assert.deepEqual([...good.agents], ['climate-lab-tools/0.1']);
	assert.match((await at({ [`${A}/robots.txt`]: 'User-agent: *\nDisallow: /', [`${A}/x`]: 'page' }, `${A}/x`)).problem, /does not allow/);
	assert.match((await at({ [`${A}/x`]: { to: `${B}/y` }, [`${B}/y`]: 'page', [`${B}/robots.txt`]: 'User-agent: *\nDisallow: /y' }, `${A}/x`)).problem, /b\.example\.net does not allow/);
	assert.match((await at({ [`${A}/robots.txt`]: 503 }, `${A}/x`)).problem, /could not be read/);
});

test('the host goes nowhere that is not public https', async () => {
	const A = 'https://a.example.net';
	for (const to of ['http://a.example.net/y', 'https://127.0.0.1/', 'https://169.254.169.254/latest/meta-data', 'https://localhost/', 'file:///etc/passwd', 'https://a.example.net:22/']) {
		const result = await at({ [`${A}/x`]: { to } }, `${A}/x`);
		assert.match(result.problem, /not public https/, to);
		assert.deepEqual(result.urls, [`${A}/robots.txt`, `${A}/x`]);
	}
	assert.match((await at({ [`${A}/x`]: { to: `${A}/x` } }, `${A}/x`)).problem, /too often/);
});

test('the host keeps the pause a site asks for, and names nobody', async () => {
	const waits = [];
	const page = 'https://a.example.net/x';
	const site = web({ [page]: 'page', 'https://a.example.net/robots.txt': 'User-agent: *\nCrawl-delay: 5' });
	const host = nodeHost({ fetch: site.fetch, sleep: async (ms) => void waits.push(ms) });
	await host.readUrl(page);
	await host.readUrl(page);
	assert.ok(waits.length === 1 && waits[0] > 4000 && waits[0] <= 5000, String(waits));
	assert.equal(userAgent(), 'climate-lab-tools/0.1');
	assert.equal(userAgent('see example.org/contact'), 'climate-lab-tools/0.1 (see example.org/contact)');
	assert.equal(userAgent('a\r\nhost: b'), 'climate-lab-tools/0.1');
});
