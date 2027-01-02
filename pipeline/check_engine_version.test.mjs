// node --test pipeline/check_engine_version.test.mjs
// Use copies of the real pin locations. Never edit a checkout or copy bundle bytes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkEngineVersion } from './check_engine_version.mjs';

const repo = join(import.meta.dirname, '..');
const manifest = 'app/package.json';
const lock = 'app/package-lock.json';
const workflow = '.github/workflows/knowledge.yml';
const wheels = [workflow, 'app/README.md', 'knowledge/README.md', 'pipeline/build_bundle.py', 'pipeline/knowledge/build.mjs'];
const atlas = 'pipeline/build_atlas.sh';
const coast = 'pipeline/build_coast_bundle.py';
const patterns = 'pipeline/build_pattern_pack.py';
const bundles = 'app/static/bundles';
const reports = readdirSync(join(repo, bundles)).filter((name) => name.endsWith('.json')).map((name) => `${bundles}/${name}`);
const files = [manifest, lock, ...wheels, atlas, coast, patterns, ...reports];
const originals = Object.fromEntries(files.map((file) => [file, readFileSync(join(repo, file), 'utf8')]));
const wasm = '@relate/relate-wasm';
const dependencies = JSON.parse(originals[manifest]).dependencies;
const spatial = Object.keys(dependencies).find((name) => name.endsWith('/spatially-relate'));
const version = dependencies[wasm];
const other = '999.0.1';

function run(t, changes = {}) {
	const root = mkdtempSync(join(tmpdir(), 'engine-pin-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [file, text] of Object.entries({ ...originals, ...changes })) {
		const path = join(root, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
	return checkEngineVersion(root);
}

test('all pins agree and can be upgraded together', (t) => {
	const current = run(t);
	assert.deepEqual(current.problems, []);
	assert.equal(current.version, version);
	const upgraded = run(t, Object.fromEntries(files.map((file) => [file, originals[file].replaceAll(version, other)])));
	assert.deepEqual(upgraded.problems, []);
	assert.equal(upgraded.version, other);
});

function rejects(file, label, edit, diagnostic = file) {
	test(`${file} rejects ${label}`, (t) => {
		const changed = edit(originals[file]);
		assert.notEqual(changed, originals[file], 'the edit must change the fixture');
		const { problems } = run(t, { [file]: changed });
		assert.ok(problems.some((p) => p.includes(file) && p.includes(diagnostic)), JSON.stringify(problems));
	});
}
const json = (edit) => (text) => {
	const data = JSON.parse(text);
	edit(data);
	return JSON.stringify(data);
};

rejects(manifest, 'a change to the source pin alone', json((app) => { app.dependencies[wasm] = other; }), `expected ${other} from app/package.json`);
rejects(manifest, 'a range', json((app) => { app.dependencies[wasm] = `^${version}`; }), 'exact version');
rejects(manifest, 'a missing pin', json((app) => { delete app.dependencies[wasm]; }), 'exact version');
for (const path of ['', `node_modules/${spatial}`]) {
	rejects(lock, `a different ${path || 'root'} dependency`, json(({ packages }) => { packages[path].dependencies[wasm] = other; }), path || 'root');
	rejects(lock, `a missing ${path || 'root'} dependency`, json(({ packages }) => { delete packages[path].dependencies[wasm]; }), path || 'root');
}
const engine = `node_modules/${wasm}`;
rejects(lock, 'a missing installed package', json(({ packages }) => { delete packages[engine]; }), engine);
rejects(lock, 'a different installed version', json(({ packages }) => { packages[engine].version = other; }), 'version');
rejects(lock, 'a different tarball', json(({ packages }) => { packages[engine].resolved = packages[engine].resolved.replace(version, other); }), 'resolved');
rejects(lock, 'a different nested copy', json(({ packages }) => {
	packages[`node_modules/${spatial}/${engine}`] = { ...packages[engine], version: other };
}), `${spatial}/${engine}`);

for (const file of wheels) {
	rejects(file, 'a different wheel', (text) => text.replace(`relate-db==${version}`, `relate-db==${other}`), other);
	rejects(file, 'an unpinned wheel', (text) => text.replace(`relate-db==${version}`, 'relate-db'));
}
for (const [pip, name] of [['pip3', 'relate-db'], ['pip', 'relate_db'], ['pip3.12', 'Relate.DB']]) {
	rejects(workflow, `a second, stale ${pip} install of ${name}`, (text) => `${text}\n    ${pip} install ${name}==${other}\n`, other);
}
rejects(workflow, 'a commented-out install', (text) => text.replace(/^(.*pip" install.*)$/m, '# $1'));
const rebuild = '.github/workflows/rebuild-knowledge.yml';
rejects(rebuild, 'a stale wheel in another workflow', () =>
	`run: "$RUNNER_TEMP/relate/bin/pip" install --retries 0 --quiet --only-binary :all: relate-db==${other}\n`, other);
rejects('.github/workflows/extra.yaml', 'an unpinned wheel', () => 'run: python -m pip install relate-db\n');
test('only knowledge.yml must install the wheel, even if another workflow installs it', (t) => {
	const extra = {
		[rebuild]: `run: pip install relate-db==${version}\n`,
		'.github/workflows/extra.yaml': 'run: pip install numpy\n'
	};
	assert.deepEqual(run(t, extra).problems, []);
	const { problems } = run(t, { ...extra, [workflow]: 'run: echo skipped\n' });
	assert.ok(problems.some((p) => p.includes(workflow) && p.includes('no pin')), JSON.stringify(problems));
});
rejects(workflow, 'a stale install on a continuation line', (text) => `${text}\n    pip install \\\n      relate-db==${other}\n`, other);
rejects('app/README.md', 'a second, stale install', (text) => `${text}\nuv pip install relate-db==${other}\n`, other);
rejects(atlas, 'a different CLI assignment', (text) => text.replace(`engine_wanted="${version}"`, `engine_wanted="${other}"`), 'engine_wanted');
rejects(atlas, 'a missing CLI assignment', (text) => text.replace(/^engine_wanted=.*$/m, ''), 'engine_wanted');
rejects(coast, 'a different CLI assignment', (text) => text.replace(`ENGINE = "${version}"`, `ENGINE = "${other}"`), 'ENGINE');
for (const file of [atlas, coast, patterns]) {
	rejects(file, 'a stale CLI prerequisite', (text) => text.replace(version, other), 'Relate CLI');
}

for (const file of reports) {
	rejects(file, 'a different engine', json((report) => { report.engine = other; }), other);
	if (JSON.parse(originals[file]).build?.tools?.relate) {
		rejects(file, 'a different build tool', json((report) => { report.build.tools.relate = other; }), 'build.tools.relate');
	}
}
rejects(`${bundles}/new.json`, 'a missing engine', () => '{}', 'engine');
rejects(`${bundles}/new.rl`, 'a missing report', () => '', 'new.json');
