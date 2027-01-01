// The commands, run as a workflow runs them, in throwaway git repositories.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { entryPath, formatEntry, validateEntries } from '../../../knowledge/core/index.mjs';
import { validGraph } from '../../../knowledge/test/cases.mjs';
import { PACK_DIR, readCommit, readManifests, readTree, repoRoot, resolveRef } from '../tree.mjs';

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const write = (root, path, text) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
};
const put = (root, entry) => write(root, entryPath(entry), formatEntry(entry));
const git = (root, ...args) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};
function directory() {
	const root = mkdtempSync(join(tmpdir(), 'knowledge-test-'));
	made.push(root);
	return root;
}
/** A repository whose first commit holds the example graph. */
function repository() {
	const root = directory();
	for (const entry of validGraph()) put(root, entry);
	write(root, 'packs/test/manifest.json', JSON.stringify({ files: [{ source: { version: '1.0', doi: '10.1234/data' }, licence: { spdx: 'CC-BY-4.0' } }] }));
	git(root, 'init', '-q', '-b', 'main');
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', 'base');
	git(root, 'checkout', '-q', '-b', 'topic');
	return root;
}
const run = (script, args, options = {}) => spawnSync(process.execPath, [join(repoRoot, 'pipeline', 'knowledge', script), ...args], { encoding: 'utf8', cwd: repoRoot, ...options });
const validate = (root, ...args) => {
	const out = run('validate.mjs', ['--root', root, '--json', ...args]);
	return { status: out.status, stderr: out.stderr, ...(out.stdout ? JSON.parse(out.stdout) : {}) };
};
const entry = (id) => validGraph().find((item) => item.id === id);

test('the entries in this repository are valid', () => {
	const tree = readTree();
	assert.deepEqual(validateEntries(tree.entries, { retired: tree.retired, manifests: readManifests(tree.entries) }), []);
});

test('exit codes tell additive, editing, protected and invalid changes apart', () => {
	const root = repository();
	assert.equal(validate(root, '--against', 'main').status, 0);

	put(root, { ...entry('study'), id: 'new-study' });
	let result = validate(root, '--against', 'main');
	assert.deepEqual([result.status, result.change.class, result.change.added], [0, 'additive', ['knowledge/entries/claims/new-study.json']], 'an uncommitted file counts');

	// Later work on main is not a change of this branch.
	git(root, 'stash', '-q', '-u');
	git(root, 'checkout', '-q', 'main');
	put(root, { ...entry('question'), id: 'question-2' });
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', 'later');
	git(root, 'checkout', '-q', 'topic');
	git(root, 'stash', 'pop', '-q');
	assert.equal(validate(root, '--against', 'main').change.class, 'additive');

	// The files built from the entries come with them. Any other file does not.
	write(root, `${PACK_DIR}/manifest.json`, '{}');
	write(root, 'app/static/bundles/knowledge.rl', 'x');
	assert.equal(validate(root, '--against', 'main').status, 0);
	rmSync(join(root, 'app'), { recursive: true });
	for (const path of ['README.md', '.github/workflows/new.yml', 'pipeline/build_bundle.py', 'app/src/x.ts', 'packs/test/manifest.json']) {
		const old = path.startsWith('packs/') ? readFileSync(join(root, path), 'utf8') : undefined;
		write(root, path, old ? `${old}\n` : 'x');
		result = validate(root, '--against', 'main');
		assert.deepEqual([result.status, result.change.class, result.change.other_files], [10, 'editing', [path]], path);
		if (old) write(root, path, old);
		else rmSync(join(root, path));
	}
	assert.equal(validate(root, '--against', 'main').status, 0);

	write(root, 'knowledge/core/validate.mjs', 'x');
	assert.equal(validate(root, '--against', 'main').status, 10, 'a change to the rules is not additive');
	rmSync(join(root, 'knowledge/core'), { recursive: true });

	put(root, { ...entry('study'), as_of: '2025' });
	assert.equal(validate(root, '--against', 'main').status, 10);
	put(root, entry('study'));

	put(root, { ...entry('assessed'), as_of: '2025' });
	result = validate(root, '--against', 'main');
	assert.equal(result.status, 11);
	assert.match(result.change.reasons[0], /^assessed is assessed/);
	put(root, entry('assessed'));

	put(root, { ...entry('assessed'), id: 'rival', quantity: { value: 9, unit: 'K' } });
	result = validate(root, '--against', 'main');
	assert.deepEqual([result.status, result.change.added.length], [11, 2], 'a rival assessed value is not merely an addition');
	rmSync(join(root, entryPath({ ...entry('assessed'), id: 'rival' })));

	put(root, { ...entry('paper'), id: 'from-later', doi: '10.1234/later', as_of: '2999-01-01' });
	result = validate(root, '--against', 'main');
	assert.deepEqual([result.status, result.problems.map((problem) => problem.rule)], [1, ['future']]);
	rmSync(join(root, entryPath({ ...entry('paper'), id: 'from-later' })));

	put(root, { ...entry('study'), id: 'new-study', updates: ['assessed'] });
	result = validate(root, '--against', 'main');
	assert.equal(result.status, 1, 'a paper cannot update an assessed value at all');

	rmSync(join(root, entryPath(entry('question'))));
	put(root, { ...entry('study'), id: 'new-study' });
	result = validate(root, '--against', 'main');
	assert.deepEqual([result.status, result.problems[0].rule, result.problems[0].id], [1, 'id-retired', 'question']);
	write(root, 'knowledge/retired/question.json', JSON.stringify({ id: 'question', retired: '2027-01-01', reason: 'Asked twice.' }));
	assert.equal(validate(root, '--against', 'main').status, 10);
});

test('a symbolic link, a stray file and a bad revision are refused', () => {
	const root = repository();
	symlinkSync('/etc/hostname', join(root, 'knowledge/entries/concepts/link.json'));
	write(root, 'knowledge/entries/concepts/note.md', 'x');
	const result = validate(root);
	assert.equal(result.status, 1);
	assert.deepEqual(result.problems.map(({ rule, message }) => [rule, message]), [['parse', 'is not a regular file'], ['parse', 'only .json files belong here']]);
	for (const ref of ['--output=x', 'a b', 'nothing-here', '$(id)']) assert.equal(validate(root, '--against', ref).status, 2, ref);
	assert.throws(() => resolveRef('-x'), /not a git revision/);
	assert.equal(run('validate.mjs', ['--nonsense']).status, 2);
});

test('--fix writes the canonical form and nothing that would lose data', () => {
	const root = repository();
	const path = join(root, entryPath(entry('paper')));
	writeFileSync(path, JSON.stringify(entry('paper')));
	assert.equal(validate(root).status, 1);
	assert.equal(validate(root, '--fix').status, 0);
	assert.equal(readFileSync(path, 'utf8'), formatEntry(entry('paper')));
	const twice = formatEntry(entry('paper')).replace('"year"', '"year": 1999,\n  "year"');
	writeFileSync(path, twice);
	assert.equal(validate(root, '--fix').status, 1);
	assert.equal(readFileSync(path, 'utf8'), twice, 'left to a person');
});

test('a commit reads the same as its checkout', () => {
	const root = repository();
	assert.deepEqual(readCommit('HEAD', root), readTree(root));
});

test('the builder is deterministic, and --check notices every difference', () => {
	const read = (root) => Object.fromEntries(readdirSync(join(root, PACK_DIR)).sort().map((file) => [file, readFileSync(join(root, PACK_DIR, file), 'utf8')]));
	const [one, two] = [repository(), repository()];
	for (const root of [one, two]) assert.equal(run('build.mjs', ['--root', root]).status, 0);
	assert.deepEqual(read(one), read(two));

	cpSync(join(repoRoot, 'app/static/bundles'), join(one, 'app/static/bundles'), { recursive: true });
	let result = run('build.mjs', ['--root', one, '--check']);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /knowledge\.rl was built from another version of the pack/);
	assert.doesNotMatch(result.stderr, /packs\/knowledge/);
	write(one, `${PACK_DIR}/nodes.Claim.jsonl`, '{}\n');
	write(one, `${PACK_DIR}/extra.jsonl`, '{}\n');
	result = run('build.mjs', ['--root', one, '--check']);
	assert.match(result.stderr, /nodes\.Claim\.jsonl differs from a fresh build/);
	assert.match(result.stderr, /extra\.jsonl is no longer built/);

	put(one, { ...entry('study'), about: ['nothing'] });
	assert.equal(run('build.mjs', ['--root', one]).status, 1, 'entries that are not valid are not built');
});

test('the impact report compares two directories', () => {
	const [before, now] = [repository(), repository()];
	put(now, { ...entry('study'), id: 'new-study', supports: ['assessed'], contrasts_with: undefined });
	put(now, { ...entry('study'), quantity: { value: 4.5, unit: 'K' } });
	const out = directory();
	const result = run('impact.mjs', ['--from', before, '--to', now, '--markdown', join(out, 'r.md'), '--json', join(out, 'r.json')]);
	assert.equal(result.status, 0, result.stderr);
	const report = JSON.parse(readFileSync(join(out, 'r.json'), 'utf8'));
	assert.equal(report.change.class, 'editing');
	assert.deepEqual(report.added.map((item) => item.id), ['new-study']);
	assert.deepEqual(report.quantities.map((row) => [row.id, row.before, row.after]), [['study', '4 K', '4.5 K']]);
	const markdown = readFileSync(join(out, 'r.md'), 'utf8');
	assert.match(markdown, /1 added, 1 changed, 0 removed; 1 displayed value changes\./);
	assert.match(markdown, /- Supports: `assessed`/);
	assert.equal(run('impact.mjs', ['--from', directory(), '--to', now]).status, 2);
});

test('the impact report of a branch names the other files it changes', () => {
	// impact.mjs works on the checkout it is in, so this one gets the tools too.
	const root = repository();
	for (const dir of ['knowledge/core', 'pipeline/knowledge']) cpSync(join(repoRoot, dir), join(root, dir), { recursive: true });
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', 'tools');
	git(root, 'branch', '-f', 'main');
	const report = (...args) => {
		const out = spawnSync(process.execPath, [join(root, 'pipeline/knowledge/impact.mjs'), '--from', 'main', ...args], { encoding: 'utf8', cwd: root });
		assert.equal(out.status, 0, out.stderr);
		return out.stdout;
	};
	put(root, { ...entry('study'), id: 'new-study' });
	assert.match(report(), /additive\. Only new entries; no existing file is touched\./);
	write(root, 'knowledge/core/text.mjs', `${readFileSync(join(root, 'knowledge/core/text.mjs'), 'utf8')}\n// looser\n`);
	write(root, 'AGENTS.md', 'x');
	const check = (text) => {
		assert.doesNotMatch(text, /no existing file is touched/);
		assert.match(text, /- File of the format or its tools: knowledge\/core\/text\.mjs/);
		assert.match(text, /- Other file: AGENTS\.md/);
	};
	check(report());
	git(root, 'add', '.');
	git(root, 'commit', '-q', '-m', 'change');
	check(report('--to', 'HEAD'));
});

test('the impact report and the query command run on this repository', () => {
	const report = run('impact.mjs', ['--from', '.', '--to', '.']);
	assert.equal(report.status, 0, report.stderr);
	assert.match(report.stdout, /0 added, 0 changed, 0 removed/);
	assert.equal(run('query.mjs', ['doi', 'https://doi.org/10.1017/9781009157896']).stdout.trim(), 'ipcc-ar6-wg1');
	assert.equal(run('query.mjs', ['doi', '10.1234/not-here']).status, 3);
	assert.equal(run('query.mjs', ['doi', 'nonsense']).status, 2);
	assert.ok(JSON.parse(run('query.mjs', ['all']).stdout).terms.length > 0);
});
