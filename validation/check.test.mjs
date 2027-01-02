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
const NEEDED = ['.gitignore', 'Cargo.toml', 'Cargo.lock', 'app/src/lib', 'app/static', 'crates', 'docs/PLAN.md', 'knowledge/entries/models', 'packs', 'pipeline/world3', 'validation'];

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

test('the repository as it is passes, and the output counts what was checked', () => {
	const { status, lines } = run();
	assert.equal(status, 0, lines.join('\n'));
	const counts = /^(\d+) models with (\d+) comparisons, (\d+) golden files, (\d+) manifests, (\d+) pack files and (\d+) bundles checked$/.exec(lines.at(-1));
	assert.ok(counts?.slice(1).every((n) => Number(n) > 0), lines.at(-1));
});
test('a gap is no problem, and the output lists it with its issue', () => {
	const { status, lines } = checkWith((copy) => copy.json(EBM, (r) => (r.models[1].gaps = [{ missing: 'Something', issue: 28 }])));
	assert.equal(status, 0, lines.join('\n'));
	assert.ok(lines.includes('  ebm/two-layer: Something (#28)'), lines.join('\n'));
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
	for (const decision of ['Use libm', 'Decision', '---']) {
		const invalid = checkWith(allow(decision));
		assert.equal(invalid.status, 1);
		assert.ok(invalid.lines[0].startsWith(`ebm.runtime_dependencies[0].decision: "${decision}" is not in`));
	}
});
fails('an exception for a dependency the crate does not have', (copy) => copy.json(EBM, (r) => (r.runtime_dependencies = [{ name: 'libm', decision: 'FaIR route' }])), 'ebm.runtime_dependencies: wdm-ebm does not depend on libm');

fails('a reference without a version', (copy) => copy.json(EBM, (r) => delete comparison(r, 'equilibria').reference.version), 'ebm/latitude-ebm.comparisons.equilibria.reference.version: missing');
fails('a publication without its table, and one without the numbers', (copy) => copy.json('validation/budget/validation.json', (r) => {
	delete comparison(r, 'ar6-table').reference.table;
	delete comparison(r, 'carried-forward').values;
}), 'budget/carbon-budget.comparisons.ar6-table.reference.table: missing', 'budget/carbon-budget.comparisons.carried-forward.values: missing');
fails('a published number that the test does not quote', (copy) => copy.json('validation/budget/validation.json', (r) => comparison(r, 'ar6-table').values.push(1234)), 'budget/carbon-budget.comparisons.ar6-table.values: 1234 is not in');
fails('a carried-forward budget quoted only in the pack', (copy) => copy.replace('app/src/lib/budget/budget.test.ts', "'1.7': 560", "'1.7': 561"), 'budget/carbon-budget.comparisons.carried-forward.values: 560 is not in app/src/lib/budget/budget.test.ts');
fails('a field nobody knows', (copy) => copy.json(EBM, (r) => (comparison(r, 'equilibria').note = 'x')), 'ebm/latitude-ebm.comparisons.equilibria.note: is not a field');
fails('an output of no known kind', (copy) => copy.json(EBM, (r) => (r.models[0].outputs[0].kind = 'predicted')), 'ebm/latitude-ebm.outputs[0].kind: must be one of observed');
fails('a record that is not JSON', (copy) => copy.write(EBM, '{'), `${EBM}: cannot be read as JSON`);

fails('a named test that does not exist', (copy) => copy.json(EBM, (r) => (comparison(r, 'equilibria').tests[0].name = 'equilibria_match')), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].name: crates/wdm-ebm/tests/golden.rs has no test "equilibria_match"');
fails('a named test that is commented out', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '#[test]\nfn equilibria_match_climlab', '// #[test]\nfn equilibria_match_climlab'), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].name:');
fails('a named test that is ignored', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '#[test]\nfn equilibria_match_climlab', '#[test]\n#[ignore]\nfn equilibria_match_climlab'), /equilibria\.tests\[0\]\.name: .* is skipped/);
fails('a named TypeScript test that is skipped', (copy) => copy.replace('app/src/lib/budget/kaya.test.ts', "test('LMDI-I on", "test.skip('LMDI-I on"), /lmdi-by-hand\.tests\[0\]\.name: .* is skipped/);

fails('a tolerance in the record that differs from the one in the test', (copy) => copy.json(EBM, (r) => (comparison(r, 'run-in-time').tolerances[0].value = 0.005)), 'ebm/latitude-ebm.comparisons.run-in-time.tolerances: the record says 0.005, but test "transient_matches_climlab"');
fails('a tolerance that differs from the shared constant', (copy) => copy.replace('crates/wdm-fair/tests/golden.rs', 'const TOLERANCE: f64 = 1e-10;', 'const TOLERANCE: f64 = 1e-9;'), 'fair/every-species: tolerance: the marker in crates/wdm-fair/tests/golden.rs says 1e-10');
fails('a tolerance loosened in the code, with record and marker left', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', 'assert!(t < 4e-3, "{t}")', 'assert!(t < 4e-2, "{t}")'), 'ebm/run-in-time: tolerance: the marker in crates/wdm-ebm/tests/golden.rs says 0.004');
fails('the global mean and its marker take the looser limit on emitted radiation', (copy) => {
	const original = '// tolerance ebm/equilibria: 1e-8\n        assert!((state.global_mean - get("global_mean")[0]).abs() < 1e-8);';
	copy.replace('crates/wdm-ebm/tests/golden.rs', original, original.replaceAll('1e-8', '1e-7'));
}, 'ebm/latitude-ebm.comparisons.equilibria.tolerances: the record says 1e-8 x3', 'ebm/latitude-ebm.comparisons.equilibria.tolerances: the record says 1e-7 x1');
fails('a count missing from a list of counts', (copy) => copy.json(EBM, (r) => comparison(r, 'equilibria').tests[0].counts.pop()), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].counts:');
fails('a count of zero', (copy) => copy.json(EBM, (r) => (comparison(r, 'equilibria').tests[0].counts[0] = 0)), 'ebm/latitude-ebm.comparisons.equilibria.tests[0].counts:');
fails('a comparison whose tolerance is not marked', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '// tolerance ebm/default-numerics: 0.006', ''), /default-numerics\.tolerances: .* holds none that is marked/);
fails('a marker that no record knows', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '// tolerance ebm/default-numerics: 0.006', '// tolerance ebm/other: 0.006'), 'crates/wdm-ebm/tests/golden.rs: marks a tolerance for ebm/other');

// Each of these loosens one limit in the code and leaves the record as it is.
const FAIR = 'crates/wdm-fair/tests/golden.rs';
const RCMIP = 'crates/wdm-fair/tests/rcmip.rs';
const BENCH = 'crates/wdm-fair/js/bench.mjs';
for (const [file, from, to, id] of [
	['crates/wdm-ebm/tests/golden.rs', 'transport < 1e-8', 'transport < 1e-2', 'ebm/equilibria'],
	['crates/wdm-ebm/tests/golden.rs', 'get("icelat")) < 1e-12', 'get("icelat")) < 5.0', 'ebm/equilibria'],
	['crates/wdm-ebm/tests/golden.rs', '(got - want).abs() < 4e-3', '(got - want).abs() < 4.0', 'ebm/run-in-time'],
	[FAIR, '("species forcing", TOLERANCE)', '("species forcing", 1e-1)', 'fair/every-species'],
	[FAIR, '("ecs", TOLERANCE)', '("ecs", 1e-2)', 'fair/energy-balance-2.3'],
	[FAIR, '("noise_covariance", TOLERANCE)', '("noise_covariance", 1e-2)', 'fair/energy-balance-2.3'],
	[RCMIP, 'Reference::V2_3, TOLERANCE)', 'Reference::V2_3, 1e-1)', 'fair/rcmip-2.3'],
	[RCMIP, '        V2_2_FOREIGN_EXP_TOLERANCE\n', '        1e-1\n', 'fair/rcmip-2.2'],
	[RCMIP, '("forcing", TOLERANCE)', '("forcing", 1e-1)', 'fair/rcmip-every-species'],
	[BENCH, 'v < TOLERANCE))) {', 'v < 1e-2))) {', 'fair/every-species'],
	[BENCH, 'v < V2_2_FOREIGN_EXP_TOLERANCE', 'v < 1e-2', 'fair/fair-2.2'],
	[BENCH, 'worst[k] < TOLERANCE', 'worst[k] < 1e-1', 'fair/full-ensemble']
]) fails(`a limit loosened in the code alone: ${from.trim()}`, (copy) => copy.replace(file, from, to), `${id}: tolerance: the marker in ${file} says`);

// The strict limits are shared with 2.3. Each 2.2 run also has a set for other math libraries.
for (const [comparison, output] of [['fair', 'airborne_fraction_co2'], ['stochastic', 'stochastic_forcing']]) {
	for (const limit of ['TOLERANCE', 'V2_2_FOREIGN_EXP_TOLERANCE']) {
		const last = `("${output}", ${limit}),\n];`;
		const versions = limit === 'TOLERANCE' ? ['2.2', '2.3'] : ['2.2'];
		fails(`a limit replaced in the ${comparison} list using ${limit}`, (copy) => copy.replace(FAIR, last, last.replace(limit, '1e-1')),
			...versions.map((v) => `fair/${comparison}-${v}: tolerance: the marker in ${FAIR} says`));
	}
}

/** The body of a Rust test replaced by nothing. */
const emptied = (name) => (copy) => {
	const [, body] = new RegExp(`fn ${name}\\(\\) (\\{\\n[\\s\\S]*?\\n\\})\\n`).exec(readFileSync(join(root, FAIR), 'utf8'));
	copy.replace(FAIR, `fn ${name}() ${body}`, `fn ${name}() {}`);
};
fails('a test that no longer uses what holds its limits', emptied('deterministic_runs_match_fair_2_3'), 'fair/fair.comparisons.fair-2.3.tests[0].through: test "deterministic_runs_match_fair_2_3" in', 'fair/fair.comparisons.fair-2.3.tolerances: the record says 1e-10, but test');
fails('a test that no longer uses either set of limits', emptied('deterministic_runs_match_fair_2_2'), 'fair/fair.comparisons.fair-2.2.tests[0].through:');
fails('a test without its body', emptied('every_species_matches_fair_2_3'), 'fair/fair.comparisons.every-species.tolerances: the record says 1e-10, but test "every_species_matches_fair_2_3"');
fails('a record that names a test without the limits', (copy) => copy.json('validation/fair/validation.json', (r) => (comparison(r, 'every-species').tests[0].name = 'the_comparison_catches_non_finite_values')), 'fair/fair.comparisons.every-species.tolerances: the record says 1e-10, but test', `${FAIR}: marks a tolerance for fair/every-species outside the tests`);
fails('a marker in a function that the record does not name', (copy) => copy.replace(FAIR, 'fn deterministic(series', '// tolerance fair/energy-balance-2.3: 1e-10\nconst OTHER: f64 = 1e-10;\n\nfn deterministic(series'), `${FAIR}: marks a tolerance for fair/energy-balance-2.3 outside the tests`);
fails('a recorded limit without a marker', (copy) => copy.replace('crates/wdm-ebm/tests/golden.rs', '        // tolerance ebm/equilibria: 1e-8\n        assert!(\n            transport', '        assert!(\n            transport'), 'ebm/latitude-ebm.comparisons.equilibria.tolerances: test "equilibria_match_climlab" in crates/wdm-ebm/tests/golden.rs has a limit of 1e-8 without a marker');
fails('a test said to hold all tolerances that holds one', (copy) => copy.json('validation/fair/validation.json', (r) => delete comparison(r, 'fair-2.2').tests[1].tolerances), 'fair/fair.comparisons.fair-2.2.tolerances: the record says 1e-10, 0.00005, but the script');
fails('a tolerance that no test holds', (copy) => copy.json('validation/fair/validation.json', (r) => comparison(r, 'fair-2.2').tests.shift()), 'fair/fair.comparisons.fair-2.2.tolerances: no test holds 1e-10');

const TURNOVER = 'app/src/lib/turnover/turnover.test.ts';
fails('a fixed lifetime allows a nonzero fraction', (copy) => copy.replace(TURNOVER, 'f === 0', 'f < 1000'), `turnover/fixed-lifetime: tolerance: the marker in ${TURNOVER} says 0`);
for (const skip of ['skip(', 'skipIf(true)(', 'todo(']) {
	fails(`a named test in a block that is skipped: describe.${skip}`, (copy) => copy.replace(TURNOVER, "describe('the stock'", `describe.${skip}'the stock'`), /exponential\.tests\[0\]\.name: .* is skipped/, /fixed-lifetime\.tests\[0\]\.name: .* is skipped/);
}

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
fails('a gap without the number of an issue', (copy) => copy.json(EBM, (r) => (r.models[1].gaps = [{ missing: 'Something' }])), 'ebm/two-layer.gaps[0].issue: missing');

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
	const skipped = (text) => names('a.ts', text).map(([, s]) => s);
	assert.deepEqual(skipped("test.skip.each([\n\t[1]\n])('a', f);\ntest.skipIf(x)('b', f);\ntest('c', { skip: true }, f);\ntest.fails('d', f);\n"), [true, true, true, true]);
	assert.deepEqual(skipped("describe.skip('x', () => {\n\tdescribe('y', () => {\n\t\ttest('a', f);\n\t});\n});\ndescribe('z', () => {\n\ttest('b', f);\n});\n"), [true, false]);
	assert.deepEqual(skipped("describe.skip.each([\n\t[1]\n])('x %s', () => {\n\ttest('a', f);\n});\ntest.concurrent('b', f);\n"), [true, false]);
});

test('the text of a test ends where the test does', () => {
	const [one, two] = testsIn('a.rs', '#[test]\nfn one() {\n    a();\n}\n\nfn helper() {}\n\n#[test]\nfn two() {}\nfn more() {}\n');
	assert.equal(one.body, '#[test]\nfn one() {\n    a();\n}\n');
	assert.equal(two.body, '#[test]\nfn two() {}\n');
});

test('a marker covers the statement below it and no more', () => {
	const marked = (code) => markersIn(`// tolerance a/b: 1e-8\n${code}`)[0].missing;
	assert.deepEqual(marked('assert!(\n    x < 0.00000001,\n);'), []);
	assert.deepEqual(marked('assert!(x < 1e-7);\nassert!(x < 1e-8);'), [1e-8]);
	assert.deepEqual(marked('assert!(x < 1e-7); // once 1e-8'), [1e-8]);
	assert.deepEqual(markersIn('// tolerance a/b: 5e-11\nexpect(x).toBeCloseTo(f(1, 2), 10);')[0].missing, []);
	assert.deepEqual(marked('assert!(x < 1e-8 && y < 1e-8);'), [1e-8]);
	assert.deepEqual(markersIn('// tolerance a/b: 1e-8 x2\nassert!(x < 1e-8 && y < 1e-8);')[0].missing, []);
	assert.deepEqual(markersIn('const T: f64 = 1e-8;\n// tolerance a/b: 1e-8\n// tolerance a/c: 1e-8\nassert!(x < T);').map((m) => m.missing), [[], []]);
	assert.deepEqual(markersIn('const T: f64 = 1e-8 * 10.0;\n// tolerance a/b: 1e-8\nassert!(x < T);')[0].missing, [1e-8]);
	assert.deepEqual(markersIn('// tolerance a/b: 0\nexpect(x).toBeLessThan(0);')[0].missing, [0]);
});

test('a Boolean matcher alone gives no evidence of equality', () => {
	const missing = (code) => markersIn(`// tolerance a/b: 0\n${code}`)[0].missing;
	assert.deepEqual(missing('expect(x < 1).toBe(true);'), [0]);
	assert.deepEqual(missing('expect(x > 1).toBe( false );'), [0]);
	assert.deepEqual(missing('expect(x < 1).toEqual(true);'), [0]);
	assert.deepEqual(missing('expect(x < 1).toBe((true));'), [0]);
	assert.deepEqual(missing("expect(x < 1, 'x === 0').toBe(true);"), [0]);
	assert.deepEqual(missing('expect(x < 1 /* x === 0 */).toBe(true);'), [0]);
	assert.deepEqual(missing('expect(values.every(x => x === 0)).toBe(true);'), []);
});
