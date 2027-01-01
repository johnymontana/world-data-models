#!/usr/bin/env node
// Check the knowledge entries, and say what kind of change a branch makes.
//
//   node pipeline/knowledge/validate.mjs                      check every rule
//   node pipeline/knowledge/validate.mjs --against origin/main   and classify the change
//   node pipeline/knowledge/validate.mjs --fix                rewrite files in canonical form first
//
// Options: --json for machine-readable output; --root <dir> for another checkout.
//
// Exit codes:
//    0   valid; with --against, nothing changed or only new entries were added
//        (and the pack and bundle built from them), none of them an assessed
//        claim, a claim that rests on assessment reports alone, or an assessment
//        report. What 0 does not say is in docs/features/knowledge-format.md.
//    1   not valid
//    2   the command was called wrongly, or git failed
//   10   valid, but existing entries or any other file of the repository is changed
//   11   valid, but assessed claims or their sources are touched or added

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RETIRED_DIR, formatEntry, shapeProblems, unretiredIds, validateEntries } from '../../knowledge/core/index.mjs';
import { changedPaths, classifyTree, mergeBase, parseOptions, readCommit, readManifests, readTree, repoRoot, runMain } from './tree.mjs';

export const EXIT = { ok: 0, invalid: 1, usage: 2, editing: 10, protected: 11 };

export function check(root = repoRoot, against, today = new Date().toISOString().slice(0, 10)) {
	const tree = readTree(root);
	const problems = validateEntries(tree.entries, { retired: tree.retired, manifests: readManifests(tree.entries, root), today });
	const result = { valid: problems.length === 0, entries: tree.entries.length, problems };
	if (against !== undefined) {
		const base = mergeBase(against, root);
		const before = readCommit(base, root);
		const change = classifyTree(before, tree, changedPaths(base, root));
		const gone = unretiredIds([...before.entries, ...before.retired], [...tree.entries, ...tree.retired]);
		for (const id of gone) problems.push({ rule: 'id-retired', id, path: '', field: 'id', message: `was removed without a file in ${RETIRED_DIR}/, so it could be used again` });
		result.valid = problems.length === 0;
		result.against = base;
		result.change = change;
	}
	return result;
}

export function exitCode(result) {
	if (!result.valid) return EXIT.invalid;
	if (result.change?.class === 'protected') return EXIT.protected;
	if (result.change?.class === 'editing') return EXIT.editing;
	return EXIT.ok;
}

function fix(root) {
	for (const item of readTree(root).entries) {
		if (item.error || shapeProblems(item.entry).some((problem) => problem.rule !== 'order')) continue;
		const text = formatEntry(item.entry);
		if (text === item.text) continue;
		// A name given twice, or a number spelled another way, is lost by parsing:
		// unless the file says exactly what was parsed, leave it to a person.
		if (item.text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1') !== JSON.stringify(item.entry)) {
			console.error(`left ${item.path} alone: it repeats a field or spells a value in an unusual way`);
			continue;
		}
		writeFileSync(join(root, item.path), text);
		console.error(`rewrote ${item.path}`);
	}
}

async function main(argv) {
	const options = parseOptions(argv, { against: 'value', root: 'value', json: 'flag', fix: 'flag' });
	const root = options.root ? resolve(options.root) : repoRoot;
	if (options.fix) fix(root);
	const result = check(root, options.against);
	if (options.json) console.log(JSON.stringify(result, null, '\t'));
	else {
		for (const { rule, id, path, field, message } of result.problems) console.log(`${path || id}: ${field ? `${field} ` : ''}${message} [${rule}]`);
		console.log(`${result.entries} entries, ${result.problems.length} ${result.problems.length === 1 ? 'problem' : 'problems'}`);
		if (result.change) {
			const { change } = result;
			console.log(`change against ${result.against.slice(0, 10)}: ${change.class} (${change.added.length} added, ${change.changed.length} changed, ${change.removed.length} removed)`);
			for (const reason of change.reasons) console.log(`  ${reason}`);
			for (const path of change.format_files) console.log(`  format or tooling file: ${path}`);
			for (const path of change.other_files) console.log(`  other file: ${path}`);
		}
	}
	return exitCode(result);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await runMain(main);
