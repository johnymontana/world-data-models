// The Node side of the knowledge graph: reading entries from a directory or
// from a git revision. Rules, labels and the pack live in knowledge/core/,
// which knows nothing of files.

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTRIES_DIR, MAX_ENTRY_BYTES, RETIRED_DIR, classifyChange, compareText, readFiles } from '../../knowledge/core/index.mjs';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** What the builder writes, from the root of the repository. */
export const PACK_DIR = 'app/static/packs/knowledge';
export const BUNDLE = 'app/static/bundles/knowledge.rl';

/** A mistake in how a command was called or set up, as opposed to in the entries. */
export class UsageError extends Error {}

function listFiles(root, dir) {
	const top = join(root, dir);
	if (!existsSync(top)) return [];
	const out = [];
	const visit = (at) => {
		for (const name of readdirSync(at)) {
			const path = join(at, name);
			const stat = lstatSync(path);
			if (stat.isDirectory()) visit(path);
			else out.push({ path: relative(root, path).split(sep).join('/'), stat });
		}
	};
	visit(top);
	return out.sort((a, b) => compareText(a.path, b.path));
}

// Anything in the tree that is not a plain, small .json file is an error, and
// is never followed or read: a pull request can contain a symbolic link.
function readDir(root, dir) {
	return listFiles(root, dir).map(({ path, stat }) => {
		if (!stat.isFile()) return { path, text: '', error: 'is not a regular file' };
		if (!path.endsWith('.json')) return { path, text: '', error: 'only .json files belong here' };
		if (stat.size > MAX_ENTRY_BYTES) return { path, text: '', error: `is larger than ${MAX_ENTRY_BYTES} bytes` };
		return readFiles([{ path, text: readFileSync(join(root, path), 'utf8') }])[0];
	});
}

/** Everything under knowledge/entries/ and knowledge/retired/ of a checkout, as items. */
export function readTree(root = repoRoot) {
	return { entries: readDir(root, ENTRIES_DIR), retired: readDir(root, RETIRED_DIR) };
}

function git(args, { root = repoRoot, input } = {}) {
	const run = spawnSync('git', args, { cwd: root, input, maxBuffer: 1024 * 1024 * 1024 });
	if (run.error) throw new UsageError(`git could not be run: ${run.error.message}`);
	if (run.status !== 0) throw new UsageError(`git ${args[0]} failed: ${run.stderr.toString().trim()}`);
	return run.stdout;
}

/** The commit a name stands for. Refuses anything that could be read as an option. */
export function resolveRef(ref, root = repoRoot) {
	if (!/^[A-Za-z0-9_][A-Za-z0-9_./@{}~^-]*$/.test(ref)) throw new UsageError(`not a git revision: ${JSON.stringify(ref)}`);
	return git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { root }).toString().trim();
}

/** Where the working tree's branch left `ref`, so that later work on `ref` does not count as a change. */
export function mergeBase(ref, root = repoRoot) {
	return git(['merge-base', resolveRef(ref, root), 'HEAD'], { root }).toString().trim();
}

/** The same as `readTree`, from a commit. */
export function readCommit(ref, root = repoRoot) {
	const commit = resolveRef(ref, root);
	const listed = git(['ls-tree', '-r', '-z', commit, '--', ENTRIES_DIR, RETIRED_DIR], { root }).toString('utf8').split('\0').filter(Boolean);
	const blobs = listed.map((line) => {
		const [meta, path] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)];
		const [mode, , hash] = meta.split(' ');
		return { mode, hash, path };
	});
	const plain = blobs.filter((blob) => blob.mode.startsWith('100') && blob.path.endsWith('.json'));
	const texts = new Map();
	if (plain.length > 0) {
		const data = git(['cat-file', '--batch'], { root, input: plain.map((blob) => `${blob.hash}\n`).join('') });
		let at = 0;
		for (const blob of plain) {
			const end = data.indexOf(10, at);
			const size = Number(data.subarray(at, end).toString().split(' ')[2]);
			texts.set(blob.path, data.subarray(end + 1, end + 1 + size).toString('utf8'));
			at = end + 1 + size + 1;
		}
	}
	const items = blobs.map(({ path }) => (texts.has(path) ? readFiles([{ path, text: texts.get(path) }])[0] : { path, text: '', error: 'is not a regular .json file' })).sort((a, b) => compareText(a.path, b.path));
	return { entries: items.filter((item) => item.path.startsWith(`${ENTRIES_DIR}/`)), retired: items.filter((item) => item.path.startsWith(`${RETIRED_DIR}/`)) };
}

/**
 * Paths that differ between a commit and the working tree, untracked files
 * included, or between two commits.
 */
export function changedPaths(commit, root = repoRoot, to) {
	const split = (buffer) => buffer.toString('utf8').split('\0').filter(Boolean);
	const tracked = split(git(['diff', '--name-only', '--no-renames', '-z', commit, ...(to ? [to] : [])], { root }));
	if (to) return tracked.sort(compareText);
	const untracked = split(git(['ls-files', '--others', '--exclude-standard', '-z'], { root }));
	return [...new Set([...tracked, ...untracked])].sort(compareText);
}

/**
 * The class of a change, files outside the entries included. `classifyChange`
 * sees entries only; a branch can also touch the rules that judge it, a workflow
 * or the app. Only new entries and the files built from them are additive.
 *
 * @param before, after  trees, as `readTree` and `readCommit` return them
 * @param paths          every path that differs; leave out if that is not known
 * @returns what `classifyChange` returns; with `paths` also `format_files` (the
 *          format, its rules and its tools) and `other_files` (anything else)
 */
export function classifyTree(before, after, paths) {
	const change = classifyChange([...before.entries, ...before.retired], [...after.entries, ...after.retired]);
	if (!paths) return change;
	const isEntry = (path) => path.startsWith(`${ENTRIES_DIR}/`) || path.startsWith(`${RETIRED_DIR}/`);
	const isBuilt = (path) => path.startsWith(`${PACK_DIR}/`) || path === BUNDLE || path === BUNDLE.replace(/\.rl$/, '.json');
	const others = paths.filter((path) => !isEntry(path) && !isBuilt(path));
	change.format_files = others.filter((path) => path.startsWith('knowledge/') || path.startsWith('pipeline/knowledge/'));
	change.other_files = others.filter((path) => !change.format_files.includes(path));
	if (others.length > 0 && change.class !== 'protected') change.class = 'editing';
	return change;
}

/** The pack manifests that entries name, parsed; null for one that is missing or not JSON. */
export function readManifests(items, root = repoRoot) {
	const manifests = new Map();
	for (const { entry } of items) {
		const path = entry?.type === 'Dataset' ? entry.manifest : undefined;
		// The same pattern the schema has: never read a path an entry made up.
		if (typeof path !== 'string' || !/^(?:app\/static\/)?packs\/[a-z0-9-]+\/manifest\.json$/.test(path)) continue;
		const file = join(root, path);
		try {
			manifests.set(path, lstatSync(file).isFile() ? JSON.parse(readFileSync(file, 'utf8')) : null);
		} catch {
			manifests.set(path, null);
		}
	}
	return manifests;
}

/** The parsed entries of a tree, or an error that names the files that cannot be read. */
export function entriesOf(tree, where) {
	const bad = tree.entries.filter((item) => item.error);
	if (bad.length > 0) throw new UsageError(`${where}: ${bad.map((item) => `${item.path} ${item.error}`).join('; ')}`);
	return tree.entries.map((item) => item.entry);
}

/**
 * Read `--name value` and `--flag` options and plain arguments.
 * `spec` maps an option name to 'value' or 'flag'.
 */
export function parseOptions(argv, spec) {
	const options = { _: [] };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!arg.startsWith('--')) {
			options._.push(arg);
			continue;
		}
		const name = arg.slice(2);
		if (!Object.hasOwn(spec, name)) throw new UsageError(`unknown option ${arg}`);
		if (spec[name] === 'flag') options[name] = true;
		else {
			if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new UsageError(`${arg} needs a value`);
			options[name] = argv[++i];
		}
	}
	return options;
}

/** Run a command's main function; a usage error is one line and exit code 2. */
export async function runMain(main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof UsageError ? error.message : error);
		process.exitCode = 2;
	}
}
