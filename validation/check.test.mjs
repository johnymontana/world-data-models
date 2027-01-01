// node --test validation/check.test.mjs
//
// Each case changes one thing in a temporary copy of the repository and expects
// check.mjs to exit 1 and to name the thing and the field. The copy is put back after each.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markersIn, testsIn } from './check.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repo, 'validation/check.mjs');
/** What the check reads. */
const NEEDED = ['.gitignore', 'Cargo.toml', 'Cargo.lock', 'app/src/lib', 'app/static', 'crates', 'docs/PLAN.md', 'knowledge/entries/models', 'packs', 'validation'];

let root;
before(() => {
	root = mkdtempSync(join(tmpdir(), 'validation-check-'));
	const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...NEEDED], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 });
	for (const file of new Set(files.split('\0'))) if (file && existsSync(join(repo, file))) cpSync(join(repo, file), join(root, file));
	// The check asks git which files there are. Nothing needs to be committed.
	execFileSync('git', ['init', '--quiet'], { cwd: root });
});
after(() => rmSync(root, { recursive: true, force: true }));

function run() {
	const { status, stdout, stderr } = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
	assert.equal(stderr, '');
	return { status, lines: stdout.trim().split('\n') };
}

/** Make changes, run the check, and put the copy back. */
function checkWith(change) {
	const saved = new Map();
	const save = (path) => {
		const at = join(root, path);
		if (!saved.has(path)) saved.set(path, existsSync(at) ? readFileSync(at) : null);
		return at;
	};
	const copy = {
		write(path, text) {
			const at = save(path);
			mkdirSync(dirname(at), { recursive: true });
			writeFileSync(at, text);
		},
		append: (path, text) => appendFileSync(save(path), text),
		remove: (path) => rmSync(save(path)),
		replace(path, from, to) {
			const text = readFileSync(join(root, path), 'utf8');
			assert.equal(text.split(from).length, 2, `${path} must hold "${from}" once`);
			copy.write(path, text.replace(from, () => to));
		},
		json(path, edit) {
			const value = JSON.parse(readFileSync(join(root, path), 'utf8'));
			edit(value);
			copy.write(path, JSON.stringify(value));
		},
		/** Change one byte and keep the size. */
		flip(path) {
			const bytes = readFileSync(save(path));
			bytes[bytes.length >> 1] ^= 1;
			writeFileSync(join(root, path), bytes);
		}
	};
	try {
		change(copy);
		return run();
	} finally {
		for (const [path, bytes] of saved) bytes === null ? rmSync(join(root, path), { force: true }) : writeFileSync(join(root, path), bytes);
	}
}

/** Each expected text is the start of a line of the output, or a pattern for one. */
function fails(name, change, ...expected) {
	test(name, () => {
		const { status, lines } = checkWith(change);
		for (const want of expected) assert.ok(lines.some((line) => (typeof want === 'string' ? line.startsWith(want) : want.test(line))), `no line for ${want} in:\n${lines.join('\n')}`);
		assert.equal(status, 1);
	});
}

const EBM = 'validation/ebm/validation.json';
const comparison = (record, id) => record.models.flatMap((m) => m.comparisons).find((c) => c.id === id);

test('the repository as it is passes, and the output counts what was checked and lists the gaps', () => {
	const { status, lines } = run();
	assert.equal(status, 0, lines.join('\n'));
	const counts = /^(\d+) models with (\d+) comparisons, (\d+) golden files, (\d+) manifests, (\d+) pack files and (\d+) bundles checked$/.exec(lines.at(-1));
	assert.ok(counts?.slice(1).every((n) => Number(n) > 0), lines.at(-1));
	const gaps = JSON.parse(readFileSync(join(root, 'validation/pattern-scaling/validation.json'), 'utf8')).models[0].gaps;
	for (const gap of gaps) assert.ok(lines.includes(`  pattern-scaling/pattern-scaling: ${gap.missing} (#${gap.issue})`));
});

// ---- models -----------------------------------------------------------------------

const newCrate = (type) => (copy) => {
	copy.replace('Cargo.toml', '"crates/wdm-ebm"', '"crates/wdm-ebm", "crates/wdm-tides"');
	copy.write('crates/wdm-tides/Cargo.toml', `[package]\nname = "wdm-tides"\nversion = "0.1.0"\nedition = "2021"\n\n[lib]\ncrate-type = [${type}]\n`);
	copy.write('crates/wdm-tides/src/lib.rs', '');
};
fails('a new cdylib crate without a record', newCrate('"cdylib", "rlib"'), 'wdm-tides: has no record: validation/tides/validation.json is missing', 'wdm-tides: validation/tides/README.md is missing');
test('a crate that is no WebAssembly module needs no record', () => assert.equal(checkWith(newCrate('"rlib"')).status, 0));
fails('a model crate under another name', (copy) => copy.replace('crates/wdm-ebm/Cargo.toml', 'name = "wdm-ebm"', 'name = "energy"'), 'energy: builds a cdylib');
fails('a record that does not list its crate', (copy) => copy.json(EBM, (r) => r.models.forEach((m) => (m.code = ['app/src/lib/models/ebm']))), 'wdm-ebm: no model in validation/ebm/validation.json lists crates/wdm-ebm');

fails('a new directory under app/src/lib/models/ without a record', (copy) => copy.write('app/src/lib/models/tides/index.ts', 'export {};\n'), 'app/src/lib/models/tides: has no record');
fails('a calculator whose record is gone', (copy) => copy.json('validation/budget/validation.json', (r) => r.models.pop()), 'app/src/lib/budget/kaya.ts: has no record');
fails('a directory under validation/ without a record', (copy) => copy.write('validation/tides/golden/a.csv', '1\n'), 'validation/tides: has no validation.json');

fails('a crate with a runtime dependency', (copy) => copy.append('crates/wdm-ebm/Cargo.toml', 'libm = "0.2"\n'), 'wdm-ebm: runtime dependency libm');
fails('a runtime dependency for one platform only', (copy) => copy.append('crates/wdm-ebm/Cargo.toml', '\n[target."cfg(unix)".dependencies]\nlibm = "0.2"\n'), 'wdm-ebm: runtime dependency libm');
test('a dependency of the tests, and a runtime one that a decision of the plan allows', () => {
	assert.equal(checkWith((copy) => copy.append('crates/wdm-ebm/Cargo.toml', '\n[dev-dependencies]\nlibm = "0.2"\n')).status, 0);
	const allow = (decision) => (copy) => {
		copy.append('crates/wdm-ebm/Cargo.toml', 'libm = "0.2"\n');
		copy.json(EBM, (r) => (r.runtime_dependencies = [{ name: 'libm', decision }]));
	};
	assert.equal(checkWith(allow('FaIR route')).status, 0);
	const invented = checkWith(allow('Use libm'));
	assert.equal(invented.status, 1);
	assert.match(invented.lines[0], /^ebm\.runtime_dependencies\[0\]\.decision: "Use libm" is not in/);
});
fails('an exception for a dependency the crate does not have', (copy) => copy.json(EBM, (r) => (r.runtime_dependencies = [{ name: 'libm', decision: 'FaIR route' }])), 'ebm.runtime_dependencies: wdm-ebm does not depend on libm');

fails('a reference without a version', (copy) => copy.json(EBM, (r) => delete comparison(r, 'equilibria').reference.version), 'ebm/latitude-ebm.comparisons.equilibria.reference.version: missing');
fails('a publication without its table, and one without the numbers', (copy) => copy.json('validation/budget/validation.json', (r) => {
	delete comparison(r, 'ar6-table').reference.table;
	delete comparison(r, 'carried-forward').values;
}), 'budget/carbon-budget.comparisons.ar6-table.reference.table: missing', 'budget/carbon-budget.comparisons.carried-forward.values: missing');
fails('a published number that the test does not quote', (copy) => copy.json('validation/budget/validation.json', (r) => comparison(r, 'ar6-table').values.push(1234)), 'budget/carbon-budget.comparisons.ar6-table.values: 1234 is not in');
fails('a field nobody knows', (copy) => copy.json(EBM, (r) => (comparison(r, 'equilibria').note = 'x')), 'ebm/latitude-ebm.comparisons.equilibria.note: is not a field');
fails('an output of no known kind', (copy) => copy.json(EBM, (r) => (r.models[0].outputs[0].kind = 'predicted')), 'ebm/latitude-ebm.outputs[0].kind: must be one of observed');
fails('a record that is not JSON', (copy) => copy.write(EBM, '{'), `${EBM}: cannot be read as JSON`);

fails('a named test that does not exist', (copy) => copy.json(EBM, (r) => (comparison(r, 'equilibria').tests[0].name = 'equilibria_match')), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].name: crates/wdm-ebm/tests/golden.rs has no test "equilibria_match"');
fails('a named test that is commented out', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '#[test]\nfn equilibria_match_climlab', '// #[test]\nfn equilibria_match_climlab'), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].name:');
fails('a named test that is ignored', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '#[test]\nfn equilibria_match_climlab', '#[test]\n#[ignore]\nfn equilibria_match_climlab'), /equilibria\.tests\[0\]\.name: .* is skipped/);
fails('a named TypeScript test that is skipped', (copy) => copy.replace('app/src/lib/budget/kaya.test.ts', "test('LMDI-I on", "test.skip('LMDI-I on"), /lmdi-by-hand\.tests\[0\]\.name: .* is skipped/);

fails('a tolerance in the record that differs from the one in the test', (copy) => copy.json(EBM, (r) => (comparison(r, 'run-in-time').tolerances[0].value = 0.005)), 'ebm/latitude-ebm.comparisons.run-in-time.tolerances: the record says 0.005, but test "transient_matches_climlab"');
fails('a tolerance that differs from the shared constant', (copy) => copy.replace('crates/wdm-fair/tests/golden.rs', 'const TOLERANCE: f64 = 1e-10;', 'const TOLERANCE: f64 = 1e-9;'), 'fair/fair.comparisons.every-species.tolerances: the record says 1e-10, but test');
fails('a tolerance loosened in the code, with record and marker left', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', 'assert!(t < 4e-3, "{t}")', 'assert!(t < 4e-2, "{t}")'), 'ebm/run-in-time: tolerance: the marker in crates/wdm-ebm/tests/golden.rs says 0.004');
fails('a comparison whose tolerance is not marked', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '// tolerance ebm/run-in-time: 0.004', ''), /run-in-time\.tolerances: .* holds none that is marked/);
fails('a marker that no record knows', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '// tolerance ebm/run-in-time: 0.004', '// tolerance ebm/other: 0.004'), 'crates/wdm-ebm/tests/golden.rs: marks a tolerance for ebm/other');

fails('one changed byte in a golden file', (copy) => copy.flip('validation/fair/golden/fair-2.3/ebm.bin'), 'fair.golden: validation/fair/golden/fair-2.3/ebm.bin does not have the recorded SHA-256');
fails('a golden file that is not listed, one that is missing, and one in no comparison', (copy) => {
	copy.write('validation/ebm/more.csv', '1\n');
	copy.remove('validation/fair/golden/fair-2.3/snapshots.bin');
	copy.json('validation/fair/validation.json', (r) => (comparison(r, 'energy-balance-2.2').golden = ['validation/fair/golden/fair-2.2/index.json']));
}, 'ebm.golden: validation/ebm/more.csv is not listed', 'fair.golden: validation/fair/golden/fair-2.3/snapshots.bin is missing', 'fair.golden: validation/fair/golden/fair-2.2/ebm.bin is used by no comparison');
fails('no way to rebuild the golden files or to check the WebAssembly module', (copy) => copy.json(EBM, (r) => {
	delete r.wasm_check;
	r.rebuild.script = 'validation/ebm/make.py';
}), 'ebm.wasm_check: missing', 'ebm.rebuild.script: validation/ebm/make.py does not exist');

fails('a missing knowledge entry with no stated reason', (copy) => copy.remove('knowledge/entries/models/two-layer-ebm.json'), 'ebm/two-layer.knowledge.model: knowledge/entries/models/two-layer-ebm.json does not exist');
fails('neither an entry nor a reason, and both', (copy) => {
	copy.json('validation/budget/validation.json', (r) => (r.models[1].knowledge = {}));
	copy.json(EBM, (r) => (r.models[1].knowledge.none = 'x'));
}, 'budget/kaya.knowledge: needs either', 'ebm/two-layer.knowledge: needs either');
fails('a knowledge entry of another type', (copy) => copy.json('knowledge/entries/models/fair.json', (e) => (e.type = 'Concept')), 'fair/fair.knowledge.model: knowledge/entries/models/fair.json is not a Model');

fails('a model without a comparison', (copy) => copy.json(EBM, (r) => {
	r.models[1].comparisons = [];
	r.golden = { 'validation/ebm/golden/climlab.txt': r.golden['validation/ebm/golden/climlab.txt'] };
	copy.remove('validation/ebm/golden/two_layer.txt');
}), 'ebm/two-layer.comparisons: none runs');
fails('a model whose only comparison is made by hand', (copy) => copy.json('validation/fair/validation.json', (r) => (r.models[0].comparisons = [comparison(r, 'full-ensemble')])), 'fair/fair.comparisons: none runs');
fails('a gap without the number of an issue', (copy) => copy.json('validation/pattern-scaling/validation.json', (r) => delete r.models[0].gaps[0].issue), 'pattern-scaling/pattern-scaling.gaps[0].issue: missing');

// ---- packs --------------------------------------------------------------------------

// One of each manifest shape: files[].path, files[].file, parts[].file.
const PATTERNS = 'app/static/packs/patterns';
fails('one changed byte in a pack file, in each shape of manifest', (copy) => {
	copy.flip('packs/observations/data/temperature-hadcrut5.csv');
	copy.flip(`${PATTERNS}/regions.json`);
	copy.flip('app/static/packs/atlas/nodes.Region.jsonl');
}, 'packs/observations/manifest.json: data/temperature-hadcrut5.csv: does not have the SHA-256', `${PATTERNS}/manifest.json: regions.json: does not have the SHA-256`, 'app/static/packs/atlas/manifest.json: nodes.Region.jsonl: does not have the SHA-256');
fails('a size that is not the file\'s', (copy) => copy.json('packs/ar6-budgets/manifest.json', (m) => (m.files[0].bytes += 1)), 'packs/ar6-budgets/manifest.json: budgets.json: does not have the size');
fails('a pack file that is not listed', (copy) => copy.write(`${PATTERNS}/tas-patterns.zarr/extra`, 'x'), `${PATTERNS}/manifest.json: tas-patterns.zarr/extra: is in the pack's directory but not listed`);
fails('a listed file that is missing', (copy) => copy.remove('packs/emissions-history/coal.csv'), 'packs/emissions-history/manifest.json: coal.csv: is listed, but is not a file');
for (const path of ['../ar6-budgets/budgets.json', 'data/../../ar6-budgets/budgets.json', '%2e%2e/ar6-budgets/budgets.json', '/packs/ar6-budgets/budgets.json', 'https://example.org/budgets.json']) {
	// The size and hash are those of the file it points to, so only the path is wrong.
	fails(`a path that leaves the pack: ${path}`, (copy) => copy.json('packs/observations/manifest.json', (m) => {
		const { files } = JSON.parse(readFileSync(join(root, 'packs/ar6-budgets/manifest.json'), 'utf8'));
		m.files.push({ ...files[0], path });
	}), `packs/observations/manifest.json: ${path}: is not a plain path`);
}
fails('a pack without a manifest, and a manifest without files', (copy) => {
	copy.write('packs/tides/a.csv', '1\n');
	copy.json('packs/ar6-budgets/manifest.json', (m) => (m.files = []));
}, 'packs/tides: has no manifest.json', 'packs/ar6-budgets/manifest.json: lists no files');
test('files that git ignores are left alone', () => assert.equal(checkWith((copy) => copy.write('app/static/model-packs/observations/manifest.json', '{}')).status, 0));

fails('a bundle that differs from its report', (copy) => copy.flip('app/static/bundles/atlas.rl'), 'app/static/bundles/atlas.json: atlas.rl does not have the SHA-256');
fails('a bundle without a report, and a report without a bundle', (copy) => {
	copy.remove('app/static/bundles/atlas.json');
	copy.remove('app/static/bundles/knowledge.rl');
}, 'app/static/bundles/atlas.rl: has no report', 'app/static/bundles/knowledge.json: app/static/bundles/knowledge.rl is missing');

// ---- reading source files --------------------------------------------------------------

test('tests are found as the frameworks see them', () => {
	const names = (file, text) => testsIn(file, text).map((t) => [t.name, t.skipped]);
	assert.deepEqual(names('a.rs', '#[test]\nfn one() {}\n/* \n#[test]\nfn no() {}\n*/\n  #[test]\n  // why\n  #[ignore = "slow"]\n  fn two() {}\nfn helper() {}\n'), [['one', false], ['two', true]]);
	assert.deepEqual(names('a.ts', "test('it\\'s', () => {});\n// test('no', () => {});\nit.skip(\"b\", f);\ntest.each([\n\t[1]\n])('each %s', f);\n"), [["it's", false], ['b', true], ['each %s', false]]);
});

test('a marker covers the statement below it and no more', () => {
	const marked = (code) => markersIn(`// tolerance a/b: 1e-8\n${code}`)[0].missing;
	assert.deepEqual(marked('assert!(\n    x < 0.00000001,\n);'), []);
	assert.deepEqual(marked('assert!(x < 1e-7);\nassert!(x < 1e-8);'), [1e-8]);
	assert.deepEqual(marked('assert!(x < 1e-7); // once 1e-8'), [1e-8]);
	assert.deepEqual(markersIn('// tolerance a/b: 5e-11\nexpect(x).toBeCloseTo(f(1, 2), 10);')[0].missing, []);
	assert.deepEqual(markersIn('// tolerance a/b: 0\nexpect(x).toBeLessThan(0);')[0].missing, [0]);
});
