#!/usr/bin/env node
// Read a source by its DOI and propose entries for the knowledge graph.
//
//   node pipeline/intake/intake.mjs <doi> --out <dir>
//        [--provider anthropic|openai|file] [--check-provider anthropic|openai]
//        [--text <file>] [--dry-run]
//        [--extract-model <id>] [--check-model <id>] [--no-check]
//
// Without --provider only the source itself is described. The key is read from
// ANTHROPIC_API_KEY or OPENAI_API_KEY and is never an argument. The `file`
// provider needs none: it writes each prompt to <dir>/model/ and reads the
// answer from there. With --check-provider, --provider extracts and that one
// checks, each with its own key. --dry-run stops before the first call to a model.
//
// Writes into <dir>, and nowhere else:
//   report.md        for the person who decides
//   result.json      the same for a program
//   entries/...      the proposed files, with their path below knowledge/
// A file of an earlier run in <dir> that this run does not write is removed.
//
// Exit code:
//    0   entries are proposed, or --dry-run ended as it should
//    1   the run stopped; report.md says why
//    2   the command was called wrongly, or the input is not a DOI
//    3   nothing to add: already in the graph, retracted, or only a notice
//    4   the file provider waits for an answer

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { entryPath, formatEntry, parseEntry } from '../../knowledge/core/index.mjs';
import { createProvider, crossProvider, reportMarkdown, runIntake } from '../../intake/core/index.mjs';
import { UsageError, entriesOf, parseOptions, readTree, repoRoot, runMain } from '../knowledge/tree.mjs';
import { fileProvider, havePdfToText, nodeHost, pdfToText, userAgent } from './lib/host.mjs';

export const EXIT = { entries: 0, 'dry-run': 0, failed: 1, declined: 1, known: 3, retracted: 3, notice: 3, waiting: 4 };
const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };
const FORMATS = { '.xml': 'xml', '.html': 'html', '.htm': 'html', '.txt': 'plain', '.md': 'plain' };

/** An empty or earlier output directory. Anything else is not ours to clean. */
function prepareOut(path) {
	const out = resolve(path);
	const inside = relative(repoRoot, out);
	if (!inside.startsWith('..') && resolve(repoRoot, inside) === out && !/^(?:dist|tmp)(?:[\\/]|$)/.test(inside)) throw new UsageError('--out must lie outside the repository, so that nothing in it is changed (or below dist/ or tmp/)');
	if (existsSync(out)) {
		if (!lstatSync(out).isDirectory()) throw new UsageError('--out is not a directory');
		const strange = readdirSync(out).filter((name) => !['report.md', 'result.json', 'entries', 'model'].includes(name));
		if (strange.length > 0) throw new UsageError(`--out holds files this command did not write, for example ${JSON.stringify(strange[0])}`);
	}
	return out;
}

async function suppliedText(path) {
	if (!existsSync(path) || !lstatSync(path).isFile()) throw new UsageError('--text is not a file');
	const kind = extname(path).toLowerCase();
	if (kind === '.pdf') {
		if (!havePdfToText()) throw new UsageError('reading a PDF needs pdftotext, which is not installed');
		return { text: await pdfToText(readFileSync(path)), format: 'pdf' };
	}
	return { text: readFileSync(path, 'utf8'), format: FORMATS[kind] };
}

/** Everything the command does, with what reaches outside replaceable for tests. */
export async function main(argv, { env = process.env, host, print = console.log, root = repoRoot } = {}) {
	const options = parseOptions(argv, { out: 'value', provider: 'value', 'check-provider': 'value', text: 'value', 'dry-run': 'flag', 'extract-model': 'value', 'check-model': 'value', 'no-check': 'flag' });
	if (options._.length !== 1 || !options.out) throw new UsageError('usage: intake.mjs <doi> --out <dir> [--provider anthropic|openai|file] [--check-provider anthropic|openai] [--text <file>] [--dry-run]');
	const out = prepareOut(options.out);
	const name = options.provider;
	if (name !== undefined && name !== 'file' && !Object.hasOwn(KEYS, name)) throw new UsageError('--provider must be anthropic, openai or file');
	const checkName = options['check-provider'];
	if (checkName !== undefined) {
		if (!Object.hasOwn(KEYS, checkName)) throw new UsageError('--check-provider must be anthropic or openai');
		if (!Object.hasOwn(KEYS, name ?? '')) throw new UsageError('--check-provider needs --provider anthropic or openai for the extraction');
		if (options['no-check']) throw new UsageError('--check-provider and --no-check exclude each other');
	}
	for (const model of [options['extract-model'], options['check-model']]) if (model !== undefined && !/^[\w.:-]{1,100}$/.test(model)) throw new UsageError('a model id has letters, digits, dots, colons and hyphens');
	const machine = host ?? nodeHost({ agent: userAgent(env.INTAKE_CONTACT) });
	let provider;
	if (name === 'file') provider = fileProvider(join(out, 'model'));
	else if (name && !options['dry-run']) {
		const client = (option, which) => {
			if (!env[KEYS[which]]) throw new UsageError(`${option} ${which} needs the key in ${KEYS[which]}`);
			return createProvider({ provider: which, key: env[KEYS[which]], fetch: machine.providerFetch ?? globalThis.fetch, onWait: ({ seconds, reason }) => print(`waiting ${seconds} s: ${reason}`) });
		};
		provider = client('--provider', name);
		if (checkName) provider = crossProvider(provider, client('--check-provider', checkName));
	}
	const tree = readTree(root);
	const result = await runIntake(options._[0], {
		known: entriesOf(tree, 'the graph'),
		retired: tree.retired.map((item) => (item.entry ?? parseEntry(item.text)).id),
		host: machine,
		provider,
		models: { extract: options['extract-model'], check: options['check-model'] },
		check: !options['no-check'],
		text: options.text ? await suppliedText(options.text) : undefined,
		dryRun: options['dry-run'],
		onProgress: ({ message }) => print(message)
	});

	mkdirSync(out, { recursive: true });
	rmSync(join(out, 'entries'), { recursive: true, force: true });
	for (const entry of result.entries ?? []) {
		// `entries/claims/x.json`: the path below knowledge/.
		const file = join(out, ...entryPath(entry).split('/').slice(1));
		if (!file.startsWith(out + sep)) throw new Error('an entry has a path outside the output directory');
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, formatEntry(entry));
	}
	writeFileSync(join(out, 'report.md'), reportMarkdown(result));
	writeFileSync(join(out, 'result.json'), `${JSON.stringify(result, null, '\t')}\n`);
	print(`${result.status}${result.error ? `: ${result.error.message}` : ''}`);
	print(`report: ${join(out, 'report.md')}`);
	return result.error?.code === 'bad-doi' ? 2 : EXIT[result.status];
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runMain((argv) => main(argv));
