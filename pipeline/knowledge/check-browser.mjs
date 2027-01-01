#!/usr/bin/env node
// Run the shared core in a real browser.
//
//   node pipeline/knowledge/check-browser.mjs
//
// Serves knowledge/ as plain static files and, in headless Chromium: loads the
// core without a bundler, runs every rule's failing case, and builds the pack
// from the repository's entries. The pack must be the one that is committed,
// byte for byte. Playwright and Chromium are expected to be installed globally;
// they are not dependencies.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACK_DIR, readManifests, readTree, repoRoot } from './tree.mjs';

function loadPlaywright() {
	const require = createRequire(import.meta.url);
	try {
		return require('playwright');
	} catch {
		const root = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' }).stdout.trim();
		return createRequire(pathToFileURL(join(root, 'noop.js')))('./playwright');
	}
}

const TYPES = { '.mjs': 'text/javascript', '.json': 'application/json' };
const server = createServer((request, response) => {
	const path = new URL(request.url, 'http://localhost').pathname;
	if (path === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>knowledge core</title>');
	const allowed = /^\/knowledge\/(?:core|test)\/[a-z]+(\.mjs)$/.exec(path);
	if (!allowed) return response.writeHead(404).end();
	return response.writeHead(200, { 'content-type': TYPES[allowed[1]] }).end(readFileSync(join(repoRoot, path)));
});
await new Promise((resolve) => server.listen(0, 'localhost', resolve));

const tree = readTree();
const input = {
	files: tree.entries.map(({ path, text }) => ({ path, text })),
	retired: tree.retired.map(({ path, text }) => ({ path, text })),
	manifests: [...readManifests(tree.entries)]
};
let browser;
let failed = false;
try {
	browser = await loadPlaywright().chromium.launch();
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(`http://localhost:${server.address().port}/`);
	const result = await page.evaluate(async ({ files, retired, manifests }) => {
		const core = await import('/knowledge/core/index.mjs');
		const { failingCases, prepareCase } = await import('/knowledge/test/cases.mjs');
		const wrong = failingCases
			.filter((item) => {
				const { items, options } = prepareCase(item);
				return !core.validateEntries(items, options).some((problem) => problem.rule === item.rule);
			})
			.map((item) => `${item.rule}: ${item.name}`);
		const items = core.readFiles(files);
		const problems = core.validateEntries(items, { retired: core.readFiles(retired), manifests: new Map(manifests) });
		const entries = items.map((item) => item.entry);
		const provenance = { source_id: 'local-source', imported_at: new Date().toISOString(), provider: 'anthropic', model: 'a-model', tool_version: '0', evidence_basis: 'abstract', text_sha256: await core.sha256Hex('text'), check_result: 'not-run', user_confirmed: false };
		const source = entries.find((entry) => entry.type === 'Source');
		const library = core.toLibraryRows([{ ...source, id: 'local-source', doi: '10.1234/local' }], provenance, { reference: entries, library: [] });
		return {
			cases: failingCases.length, wrong, problems, pack: (await core.buildPack(entries)).files,
			impact: core.impactMarkdown(core.compareEntries([], entries)), label: library.nodes.Source[0].label, agent: navigator.userAgent
		};
	}, input);

	const check = (name, ok, detail = '') => {
		console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
		if (!ok) failed = true;
	};
	check('the core loads without a bundler and without errors', errors.length === 0, errors.join('; '));
	check(`${result.cases} failing cases are each reported under their rule`, result.wrong.length === 0, result.wrong.join('; '));
	check(`${input.files.length} entries of the repository are valid`, result.problems.length === 0, JSON.stringify(result.problems.slice(0, 3)));
	const different = result.pack.filter(({ file, text }) => readFileSync(join(repoRoot, PACK_DIR, file), 'utf8') !== text).map(({ file }) => file);
	check(`the pack built in the browser is the committed one (${result.pack.length} files)`, different.length === 0, different.join(', '));
	check('an impact report can be written', result.impact.includes('### Added'));
	check('a local import gets its label', result.label.startsWith('Imported by you, not reviewed by the project'), result.label);
	console.log(result.agent);
} finally {
	await browser?.close();
	server.close();
}
process.exitCode = failed ? 1 : 0;
