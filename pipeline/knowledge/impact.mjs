#!/usr/bin/env node
// Report what a change does to the knowledge graph.
//
//   node pipeline/knowledge/impact.mjs --from origin/main
//   node pipeline/knowledge/impact.mjs --from <ref or directory> --to <ref or directory> \
//        --markdown report.md --json report.json
//
// `--to` defaults to this checkout as it is, uncommitted files included. A
// directory is the root of a checkout (it holds knowledge/entries/). With a
// revision for `--from` and no `--to`, the comparison starts where the branch
// left that revision. Files other than entries are compared too, except when a
// side is a directory; the report says so. Without --markdown or --json the Markdown goes to
// standard output. Exit codes: 0 done, 1 a side is not valid, 2 called wrongly.

import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ENTRIES_DIR, compareEntries, impactMarkdown, validateEntries } from '../../knowledge/core/index.mjs';
import { UsageError, changedPaths, classifyTree, entriesOf, mergeBase, parseOptions, readCommit, readTree, repoRoot, resolveRef, runMain } from './tree.mjs';

function read(where) {
	if (existsSync(where) && statSync(where).isDirectory()) {
		if (!existsSync(join(where, ENTRIES_DIR))) throw new UsageError(`${where} has no ${ENTRIES_DIR}/`);
		return readTree(resolve(where));
	}
	return readCommit(where);
}

async function main(argv) {
	const options = parseOptions(argv, { from: 'value', to: 'value', markdown: 'value', json: 'value' });
	if (!options.from) throw new UsageError('--from is required: a git revision or a directory');
	const isDir = existsSync(options.from) && statSync(options.from).isDirectory();
	const from = options.to || isDir ? options.from : mergeBase(options.from);
	const before = read(from);
	const after = options.to ? read(options.to) : readTree(repoRoot);
	for (const [side, tree] of [['from', before], ['to', after]]) {
		const problems = validateEntries(tree.entries, { retired: tree.retired });
		if (problems.length === 0) continue;
		for (const { rule, id, path, field, message } of problems) console.error(`${side}: ${path || id}: ${field} ${message} [${rule}]`);
		return 1;
	}
	// What else differs is known between two commits, or a commit and this checkout.
	const toIsDir = options.to && existsSync(options.to) && statSync(options.to).isDirectory();
	const paths = isDir || toIsDir ? undefined : changedPaths(resolveRef(from), repoRoot, options.to && resolveRef(options.to));
	const change = classifyTree(before, after, paths);
	const impact = compareEntries(entriesOf(before, 'from'), entriesOf(after, 'to'));
	const markdown = impactMarkdown(impact, { change });
	if (options.markdown) writeFileSync(options.markdown, markdown);
	if (options.json) writeFileSync(options.json, JSON.stringify({ change, ...impact }, null, '\t') + '\n');
	if (!options.markdown && !options.json) process.stdout.write(markdown);
	return 0;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runMain(main);
