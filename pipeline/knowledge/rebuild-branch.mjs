// Both phases use disposable checkouts at the same two commits. Only build
// executes the branch. Apply stages bytes in the index of a fresh checkout.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const pack = 'app/static/packs/knowledge';
const fixed = ['knowledge/schema/entry.schema.json', 'app/static/bundles/knowledge.rl', 'app/static/bundles/knowledge.json', pack + '/manifest.json'];
function generated(path) {
	return fixed.includes(path) || (path.startsWith(pack + '/') && /^(?:nodes|rels)(?:\.[A-Za-z0-9_]+)+\.jsonl$/.test(path.slice(pack.length + 1)));
}

function git(root, args, { input, accept = [0] } = {}) {
	const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=knowledge-rebuild', '-c', 'user.email=knowledge-rebuild', ...args], {
		cwd: root, input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
	});
	if (result.error) throw result.error;
	if (!accept.includes(result.status)) throw new Error(`git ${args[0]} failed: ${JSON.stringify(result.stderr.trim())}`);
	return result;
}

const sha = /^[a-f0-9]{40}$/;
const paths = (result) => result.stdout.split('\0').filter(Boolean);
const revision = (root, ref) => git(root, ['rev-parse', '--verify', ref]).stdout.trim();

function merge({ root, main, head }) {
	if (!sha.test(main) || !sha.test(head) || revision(root, 'HEAD') !== head || revision(root, main + '^{commit}') !== main) {
		throw new Error('Expected a checkout of the pull request head with the pinned main commit available.');
	}
	if (git(root, ['status', '--porcelain']).stdout) throw new Error('Use a clean disposable checkout.');
	const result = git(root, ['merge', '--no-edit', '--no-commit', '--no-ff', main], { accept: [0, 1] });
	const conflicts = paths(git(root, ['diff', '--name-only', '--diff-filter=U', '-z']));
	const other = conflicts.filter((file) => !generated(file));
	if (other.length) throw new Error(`Resolve these conflicts locally: ${JSON.stringify(other)}`);
	if (result.status && !conflicts.length) throw new Error('Git could not merge main.');
	const merging = git(root, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'], { accept: [0, 1] }).stdout.trim();
	if (merging && merging !== main) throw new Error('Unexpected merge parent.');
	if (!merging) git(root, ['merge-base', '--is-ancestor', main, head]);
	return Boolean(merging);
}

function build({ root, head, main, output, python }) {
	if (!python) throw new Error('build requires --python with the pinned relate-db wheel.');
	for (const args of [['validate.mjs'], ['build.mjs', '--python', python]]) {
		const result = spawnSync(process.execPath, [join(root, 'pipeline/knowledge', args[0]), ...args.slice(1)], { cwd: root, stdio: 'inherit' });
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`${args[0]} failed. Nothing was pushed.`);
	}
	const files = {};
	for (const path of new Set([...fixed, ...readdirSync(join(root, pack)).map((name) => pack + '/' + name)])) {
		const file = join(root, path);
		if (!generated(path) || !lstatSync(file).isFile()) throw new Error(`Unexpected generated file ${JSON.stringify(path)}`);
		files[path] = readFileSync(file).toString('base64');
	}
	mkdirSync(output, { recursive: true });
	writeFileSync(join(output, 'generated.json'), JSON.stringify({ head, main, files }), { flag: 'wx' });
}

// File names, modes, object ids and merge parents outside the generated set
// must be exactly what our own merge produced. Never run a branch's builder here.
function index(root) {
	const entries = paths(git(root, ['ls-files', '--stage', '-z']));
	const kept = [], replace = new Set();
	for (const entry of entries) {
		const name = entry.slice(entry.indexOf('\t') + 1);
		if (generated(name)) replace.add(name);
		else kept.push(entry);
	}
	return { kept: kept.join('\0'), replace };
}

export function readGenerated({ output, main, head }) {
	const path = join(output, 'generated.json');
	if (!lstatSync(path).isFile()) throw new Error('Expected one regular file.');
	const data = JSON.parse(readFileSync(path, 'utf8'));
	if (data.main !== main || data.head !== head) throw new Error('The generated files belong to different commits.');
	const files = new Map();
	for (const [name, body] of Object.entries(data.files)) {
		if (!generated(name) || typeof body !== 'string') throw new Error(`Unexpected artifact path ${JSON.stringify(name)}`);
		const bytes = Buffer.from(body, 'base64');
		if (bytes.toString('base64') !== body) throw new Error('Invalid file encoding.');
		files.set(name, bytes);
	}
	for (const file of fixed) if (!files.get(file)?.length) throw new Error(`Missing ${file}`);
	const manifest = JSON.parse(files.get(pack + '/manifest.json'));
	const report = JSON.parse(files.get('app/static/bundles/knowledge.json'));
	const schema = JSON.parse(files.get('knowledge/schema/entry.schema.json'));
	if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('Expected a schema object.');
	if (!Array.isArray(manifest?.parts) || !manifest.parts.length) throw new Error('Missing pack parts.');
	const expected = new Set(fixed);
	function verify(path, { bytes, sha256 }) {
		const data = files.get(path);
		if (!data || data.length !== bytes || createHash('sha256').update(data).digest('hex') !== sha256) {
			throw new Error(`Missing or changed generated file ${JSON.stringify(path)}`);
		}
	}
	verify('app/static/bundles/knowledge.rl', report);
	for (const part of manifest.parts) {
		if (typeof part?.file !== 'string') throw new Error('Expected a pack filename.');
		const path = pack + '/' + part.file;
		if (expected.has(path)) throw new Error('Repeated pack file.');
		expected.add(path);
		verify(path, part);
	}
	if (expected.size !== files.size) throw new Error('Unexpected file outside the manifest.');
	return files;
}

function apply(options, merging) {
	const { root, head } = options;
	const files = readGenerated(options);
	const before = index(root);
	const edits = [...before.replace].map((path) => '0 ' + '0'.repeat(40) + '\t' + path);
	for (const [path, input] of files) {
		const hash = git(root, ['hash-object', '-w', '--no-filters', '--stdin'], { input }).stdout.trim();
		edits.push(`100644 ${hash}\t${path}`);
	}
	git(root, ['update-index', '-z', '--index-info'], { input: edits.join('\0') + '\0' });
	if (index(root).kept !== before.kept) throw new Error('A file outside the generated set changed.');
	if (!merging && git(root, ['diff', '--cached', '--quiet', head], { accept: [0, 1] }).status === 0) {
		console.log('The branch and the generated files are up to date.');
		return;
	}
	git(root, ['commit', '--no-gpg-sign', '-m', merging ? 'Merge main and rebuild the knowledge pack and bundle' : 'Rebuild the knowledge pack and bundle']);
	console.log(`Prepared ${revision(root, 'HEAD')}.`);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	try {
		const { positionals, values } = parseArgs({
			allowPositionals: true,
			options: Object.fromEntries(['root', 'main', 'head', 'output', 'python'].map((key) => [key, { type: 'string' }]))
		});
		const [phase] = positionals;
		if (positionals.length !== 1 || !['build', 'apply'].includes(phase) || !values.root || !values.output) {
			throw new Error('Usage: rebuild-branch.mjs build|apply --root DIR --main SHA --head SHA --output DIR [--python FILE]');
		}
		const options = { ...values, root: resolve(values.root), output: resolve(values.output) };
		const merging = merge(options);
		if (phase === 'build') build(options);
		else apply(options, merging);
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
