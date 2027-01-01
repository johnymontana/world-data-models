// The two jobs use separate disposable checkouts. Only the generated files
// cross from the build to the checkout that can commit.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { entryPath, formatEntry } from '../../../knowledge/core/index.mjs';
import { validGraph, validManifests } from '../../../knowledge/test/cases.mjs';
import { BUNDLE, PACK_DIR, repoRoot } from '../tree.mjs';

const python = resolve(process.env.RELATE_PYTHON ?? join(repoRoot, '.venv/bin/python'));
const command = join(repoRoot, 'pipeline/knowledge/rebuild-branch.mjs');
const env = {
	...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
	GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test'
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const entry = (id) => validGraph().find((item) => item.id === id);
function write(root, path, text) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}
const put = (root, item) => write(root, entryPath(item), formatEntry(item));
function commit(root, message) {
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', message);
}
function build(root, ...args) {
	execFileSync(process.execPath, ['pipeline/knowledge/build.mjs', '--python', python, ...args], { cwd: root, env });
}

function repository(t) {
	const dir = mkdtempSync(join(tmpdir(), 'knowledge-rebuild-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, 'branch');
	git(dir, 'init', '-q', '-b', 'main', root);
	for (const path of ['knowledge/core', 'pipeline/knowledge', 'pipeline/build_bundle.py']) {
		cpSync(join(repoRoot, path), join(root, path), { recursive: true });
	}
	for (const item of validGraph()) put(root, item.id === 'study' ? { ...item, verification: 'to-verify' } : item);
	for (const [path, manifest] of validManifests()) write(root, path, JSON.stringify(manifest));
	build(root);
	commit(root, 'base');
	git(root, 'branch', 'topic');
	return root;
}

function rebuild(root, problem) {
	const main = git(root, 'rev-parse', 'main');
	const head = git(root, 'rev-parse', 'topic');
	const output = join(dirname(root), 'generated');
	const args = ['--main', main, '--head', head, '--output', output];
	const run = (step, checkout, ...extra) => {
		const result = spawnSync(process.execPath, [command, step, '--root', checkout, ...args, ...extra], {
			cwd: dirname(root), env, encoding: 'utf8'
		});
		assert.ifError(result.error);
		assert.equal(result.signal, null);
		return { status: result.status, log: result.stdout + result.stderr };
	};

	const built = run('build', root, '--python', python);
	assert.equal(git(root, 'rev-parse', 'HEAD'), head);
	assert.equal(git(root, 'rev-parse', 'topic'), head);
	if (problem) {
		assert.notEqual(built.status, 0, built.log);
		assert.ok(built.log.includes(problem), built.log);
		return;
	}
	assert.equal(built.status, 0, built.log);
	const writer = join(dirname(root), 'write');
	git(root, 'clone', '-q', '--no-hardlinks', '--branch', 'topic', root, writer);
	const applied = run('apply', writer);
	assert.equal(applied.status, 0, applied.log);

	// The writer updates the index. Check the actual commit in a fresh clone.
	const checkout = join(dirname(root), 'result');
	git(writer, 'clone', '-q', '--no-hardlinks', writer, checkout);
	assert.equal(git(checkout, 'rev-parse', 'HEAD'), git(writer, 'rev-parse', 'HEAD'));
	build(checkout, '--check');
	return { checkout, main, head, log: applied.log };
}

test('merging two independently built additions keeps both entries in a fresh pack and bundle', (t) => {
	const root = repository(t);
	const first = { ...entry('question'), id: 'first' };
	const second = { ...entry('question'), id: 'second' };
	git(root, 'switch', '-q', '-c', 'first');
	put(root, first);
	build(root);
	commit(root, 'first addition');
	git(root, 'switch', '-q', 'main');
	git(root, 'merge', '--ff-only', 'first');
	git(root, 'switch', '-q', 'topic');
	put(root, second);
	build(root);
	commit(root, 'second addition');

	const { checkout, head, main } = rebuild(root);
	assert.equal(git(checkout, 'show', '-s', '--format=%P', 'HEAD'), `${head} ${main}`);
	for (const item of [first, second]) {
		assert.equal(readFileSync(join(checkout, entryPath(item)), 'utf8'), formatEntry(item));
	}
});

const shared = { ...entry('question'), id: 'shared' };
for (const path of [entryPath(shared), 'knowledge/README.md', '.github/workflows/knowledge.yml']) {
	test(`a conflict in ${path} names the path and leaves the branch unchanged`, (t) => {
		const root = repository(t);
		for (const branch of ['main', 'topic']) {
			git(root, 'switch', '-q', branch);
			if (path === entryPath(shared)) put(root, { ...shared, question: `Question from ${branch}?` });
			else write(root, path, `name: ${branch}\n`);
			commit(root, branch);
		}
		rebuild(root, path);
	});
}

test('a clean merge with two ids for one DOI fails validation and leaves the branch unchanged', (t) => {
	const root = repository(t);
	for (const branch of ['main', 'topic']) {
		git(root, 'switch', '-q', branch);
		put(root, { ...entry('paper'), id: `source-${branch}`, doi: '10.1234/shared' });
		commit(root, branch);
	}
	rebuild(root, 'doi-duplicate');
});

test('an up-to-date branch has nothing to push', (t) => {
	const root = repository(t);
	git(root, 'switch', '-q', 'topic');
	put(root, { ...entry('question'), id: 'another' });
	build(root);
	commit(root, 'already built');
	const { checkout, head, log } = rebuild(root);
	assert.match(log, /up to date/i);
	assert.equal(git(checkout, 'rev-parse', 'HEAD'), head);
});

test('checking a claim adds one commit with only the changed pack and bundle files', (t) => {
	const root = repository(t);
	git(root, 'switch', '-q', 'topic');
	put(root, entry('study'));
	commit(root, 'mark claim checked');
	const { checkout, head } = rebuild(root);
	assert.equal(git(checkout, 'show', '-s', '--format=%P', 'HEAD'), head);
	assert.deepEqual(git(checkout, 'diff', '--name-only', head, 'HEAD').split('\n'), [
		BUNDLE.replace(/\.rl$/, '.json'), BUNDLE, `${PACK_DIR}/manifest.json`, `${PACK_DIR}/nodes.Claim.jsonl`
	]);
});

test('apply accepts the generated files only for this merge and with the reported bytes', async (t) => {
	const { readGenerated } = await import('../rebuild-branch.mjs');
	const output = mkdtempSync(join(tmpdir(), 'knowledge-artifact-'));
	t.after(() => rmSync(output, { recursive: true, force: true }));
	const pack = JSON.parse(readFileSync(join(repoRoot, PACK_DIR, 'manifest.json')));
	const files = {};
	const paths = [
		'knowledge/schema/entry.schema.json', BUNDLE, BUNDLE.replace(/\.rl$/, '.json'),
		PACK_DIR + '/manifest.json', ...pack.parts.map((part) => PACK_DIR + '/' + part.file)
	];
	for (const path of paths) files[path] = readFileSync(join(repoRoot, path)).toString('base64');
	const read = (edits) => {
		write(output, 'generated.json', JSON.stringify({ main: 'a', head: 'b', files, ...edits }));
		return readGenerated({ output, main: 'a', head: 'b' });
	};
	assert.equal(read({}).size, paths.length);
	const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
	const fixed = Object.fromEntries(paths.slice(0, 4).map((path) => [path, files[path]]));
	for (const parts of ['', [], null]) {
		assert.throws(() => read({ files: { ...fixed, [paths[3]]: encode({ ...pack, parts }) } }), /Missing pack parts/);
	}
	const parts = [{ ...pack.parts[0], file: [pack.parts[0].file] }, ...pack.parts.slice(1)];
	assert.throws(() => read({ files: { ...files, [paths[3]]: encode({ ...pack, parts }) } }), /pack filename/);
	for (const value of [null, [], 'schema']) {
		assert.throws(() => read({ files: { ...files, [paths[0]]: encode(value) } }), /schema object/);
	}
	assert.throws(() => read({ main: 'c' }), /different commits/);
	assert.throws(() => read({ head: 'c' }), /different commits/);
	for (const path of ['knowledge/README.md', PACK_DIR + '/../../x', 'app/static/bundles/knowledge.mjs']) {
		assert.throws(() => read({ files: { ...files, [path]: 'YQ==' } }), /Unexpected artifact path/);
	}
	assert.throws(() => read({ files: { ...files, [BUNDLE]: 'YQ==' } }), /changed generated file/);
	assert.throws(() => read({ files: { ...files, [paths.at(-1)]: undefined } }), /Missing/);
	assert.throws(() => read({ files: { ...files, [PACK_DIR + '/nodes.Extra.jsonl']: 'YQ==' } }), /outside the manifest/);
});
