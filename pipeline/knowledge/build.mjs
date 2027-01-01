#!/usr/bin/env node
// Build the knowledge pack and bundle from knowledge/entries/.
//
//   node pipeline/knowledge/build.mjs                       write the pack
//   node pipeline/knowledge/build.mjs --python <python>     and the .rl bundle
//   node pipeline/knowledge/build.mjs --check [--python …]  write nothing; fail if what is committed differs
//
// <python> needs the relate-db wheel, pinned to the app's engine version:
//   uv venv .venv && uv pip install --python .venv/bin/python relate-db==1.7.0
// Without it the pack is written and the bundle is left as it is; `--check`
// then only compares the bundle's report with the pack.
//
// Exit codes: 0 done or up to date, 1 entries not valid or output out of date,
// 2 called wrongly.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { buildPack, jsonSchema, sha256Hex } from '../../knowledge/core/index.mjs';
import { BUNDLE, PACK_DIR, UsageError, entriesOf, parseOptions, readTree, repoRoot, runMain } from './tree.mjs';
import { check } from './validate.mjs';

const SCHEMA_FILE = 'knowledge/schema/entry.schema.json';
const schemaText = () => JSON.stringify(jsonSchema(), null, '\t') + '\n';

/** The pack for a checkout, after validating its entries. */
export async function packFor(root = repoRoot) {
	const { problems } = check(root);
	if (problems.length > 0) {
		for (const { rule, id, path, field, message } of problems) console.error(`${path || id}: ${field} ${message} [${rule}]`);
		throw new Error('the entries are not valid; nothing was built');
	}
	return buildPack(entriesOf(readTree(root), root));
}

function writeDir(dir, files) {
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const { file, text } of files) writeFileSync(join(dir, file), text);
}

/** Write the pack into a checkout. Used by `npm run packs` as well. */
export async function writeKnowledgePack(root = repoRoot) {
	const { files, manifest } = await packFor(root);
	writeDir(join(root, PACK_DIR), files);
	mkdirSync(dirname(join(root, SCHEMA_FILE)), { recursive: true });
	writeFileSync(join(root, SCHEMA_FILE), schemaText());
	console.log(`knowledge: ${manifest.nodes} nodes, ${manifest.relationships} relationships, ${manifest.bytes} bytes`);
	return manifest;
}

function buildBundle(python, packDir, out) {
	const run = spawnSync(python, [join(repoRoot, 'pipeline', 'build_bundle.py'), packDir, out], { encoding: 'utf8', env: { ...process.env, RELATE_TELEMETRY: '0', DO_NOT_TRACK: '1' } });
	if (run.error) throw new UsageError(`${python} could not be run: ${run.error.message}`);
	if (run.status !== 0) throw new UsageError(`build_bundle.py failed:\n${run.stderr}`);
}

/** Every way the committed output differs from a fresh build: a list of messages. */
async function differences(root, python) {
	const out = [];
	const { files, manifest } = await packFor(root);
	const dir = join(root, PACK_DIR);
	const present = existsSync(dir) ? readdirSync(dir) : [];
	for (const { file, text } of files) {
		if (!present.includes(file)) out.push(`${PACK_DIR}/${file} is missing`);
		else if (readFileSync(join(dir, file), 'utf8') !== text) out.push(`${PACK_DIR}/${file} differs from a fresh build`);
	}
	for (const file of present) if (!files.some((built) => built.file === file)) out.push(`${PACK_DIR}/${file} is no longer built`);
	const schema = join(root, SCHEMA_FILE);
	if (!existsSync(schema) || readFileSync(schema, 'utf8') !== schemaText()) out.push(`${SCHEMA_FILE} differs from knowledge/core/schema.mjs`);

	const bundle = join(root, BUNDLE);
	const reportFile = bundle.replace(/\.rl$/, '.json');
	if (!existsSync(bundle) || !existsSync(reportFile)) return [...out, `${BUNDLE} or its report is missing`];
	const report = JSON.parse(readFileSync(reportFile, 'utf8'));
	if (report.pack.sha256 !== manifest.sha256) out.push(`${BUNDLE} was built from another version of the pack`);
	if (report.sha256 !== (await sha256Hex(readFileSync(bundle)))) out.push(`${BUNDLE} does not match its report`);
	if (python) {
		const work = mkdtempSync(join(tmpdir(), 'knowledge-build-'));
		try {
			writeDir(join(work, 'pack'), files);
			const fresh = join(work, basename(BUNDLE));
			buildBundle(python, join(work, 'pack'), fresh);
			if (!readFileSync(fresh).equals(readFileSync(bundle))) out.push(`${BUNDLE} differs from a fresh build`);
			if (readFileSync(fresh.replace(/\.rl$/, '.json'), 'utf8') !== readFileSync(reportFile, 'utf8')) out.push(`${BUNDLE.replace(/\.rl$/, '.json')} differs from a fresh build`);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}
	return out;
}

async function main(argv) {
	const options = parseOptions(argv, { check: 'flag', python: 'value', root: 'value' });
	const root = options.root ? resolve(options.root) : repoRoot;
	try {
		if (options.check) {
			const found = await differences(root, options.python);
			for (const message of found) console.error(message);
			if (found.length > 0) console.error('Rebuild with `node pipeline/knowledge/build.mjs --python <python with relate-db>` and commit the result.');
			else console.log(options.python ? 'the pack, the schema and the bundle match a fresh build' : 'the pack and the schema match a fresh build; the bundle names this pack but was not rebuilt (no --python)');
			return found.length > 0 ? 1 : 0;
		}
		await writeKnowledgePack(root);
		if (options.python) {
			buildBundle(options.python, join(root, PACK_DIR), join(root, BUNDLE));
			console.log(`bundle: ${BUNDLE}`);
		} else console.error(`note: ${BUNDLE} was not rebuilt; pass --python to do so before committing`);
		return 0;
	} catch (error) {
		if (error instanceof UsageError) throw error;
		console.error(error.message);
		return 1;
	}
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runMain(main);
