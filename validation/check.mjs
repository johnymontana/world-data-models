#!/usr/bin/env node
// Checks two standing rules of this repository (AGENTS.md rules 2, 3 and 6):
//
//   node validation/check.mjs [repository root]
//
// 1. Every model has a record, validation/<family>/validation.json, and the
//    record is true: the golden files have the recorded hashes, the named tests
//    exist and hold the recorded tolerances, the knowledge entry exists, and a
//    model crate has no runtime dependencies. README.md here has the format.
// 2. Every pack manifest and bundle report matches the files it describes.
//
// Needs Node, git and cargo, nothing else. Prints every problem and exits 1 if
// there is one. Files that git ignores are not looked at, so builds do not matter.
//
// Licences are tested in app/src/lib/packs/licence.test.ts, and that the FaIR golden
// files were made from the pack that is here in validation/fair/verify_checksums.py.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Models that are neither a crate nor a directory under app/src/lib/models/. Add a new calculator here. */
export const CALCULATORS = ['app/src/lib/budget/budget.ts', 'app/src/lib/budget/kaya.ts', 'app/src/lib/degree-days/degree-days.ts', 'app/src/lib/experiments/is-warming-accelerating/trend.ts', 'app/src/lib/globe/warming.ts', 'app/src/lib/turnover/turnover.ts'];

/** docs/PLAN.md section 9. */
const KINDS = ['observed', 'assessed', 'emulated', 'illustrative'];

/** Files in validation/<family>/ that are not golden files. */
const NOT_GOLDEN = /^(README\.md|validation\.json|\.gitignore|requirements[^/]*\.txt|[^/]+\.(py|mjs))$/;

const SHA256 = /^[0-9a-f]{64}$/;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const listOf = (ok) => (v) => Array.isArray(v) && v.length > 0 && v.every(ok);
const same = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
const sameSet = (a, b) => a.every((x) => b.some((y) => same(x, y))) && b.every((y) => a.some((x) => same(x, y)));

/** Every file of the repository, new ones included and ignored ones not. */
function repositoryFiles(root) {
	const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
	return [...new Set(out.split('\0'))].filter((path) => path && existsSync(join(root, path))).sort();
}

// ---- reading tests ------------------------------------------------------------

/** Blank out block comments that start a line, so that a test in one does not count. Every character keeps its place. */
const withoutBlockComments = (source) => source.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (text) => text.replace(/[^\n]/g, ' '));
const withoutLineComment = (line) => line.replace(/(^|\s)\/\/.*$/, '');
const withoutLineComments = (code) => code.split('\n').map(withoutLineComment).join('\n');

/**
 * Where the item that starts on the line at `start` ends: after the first line
 * with the same indent that ends in `;` or `}`. The code here is formatted, so
 * that is the line that closes it.
 */
function endOf(source, start) {
	const indent = /^[ \t]*/.exec(source.slice(start))[0];
	let at = start;
	for (const line of source.slice(start).split('\n')) {
		at += line.length + 1;
		if (/^[ \t]*/.exec(line)[0] === indent && /[;}]$/.test(withoutLineComment(line).trimEnd())) break;
	}
	return Math.min(at, source.length);
}

/** What may follow `test` or `describe` in a block that runs: test.each, describe.only. Anything else, such as skip, skipIf, todo and fails, is no evidence. */
const RUNS = ['only', 'each', 'for', 'concurrent', 'sequential', 'shuffle'];

/** The tests a Rust, JavaScript or TypeScript file declares, with the place and the text of each. */
export function testsIn(file, text) {
	const source = withoutBlockComments(text);
	const test = (name, at, skipped) => ({ name, at, end: endOf(source, at), body: source.slice(at, endOf(source, at)), skipped });
	if (file.endsWith('.rs')) {
		return [...source.matchAll(/^[ \t]*#\[test\]((?:\s*(?:\/\/[^\n]*|#\[[^\n]*\]))*)\s*fn\s+(\w+)/gm)].map((m) => test(m[2], m.index, /#\[(ignore|cfg)/.test(m[1])));
	}
	const blocks = [...source.matchAll(/^[ \t]*(test|it|describe|suite)((?:\.\w+)*)\(/gm)].flatMap((m) => {
		const modifiers = m[2].split('.').slice(1);
		const code = source.slice(m.index, endOf(source, m.index));
		// The name comes first, or after the first call: test.each([…])('name', …), describe.skipIf(…)('name', …).
		const named = /^[ \t]*[\w.]+\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(code) ?? /\)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(code);
		if (!named) return [];
		const options = /^\s*,\s*\{[^}\n]*\b(skip|todo|fails)\b/.test(code.slice(named.index + named[0].length));
		return [{ ...test(named[2].replace(/\\(.)/g, '$1'), m.index, options || modifiers.some((x) => !RUNS.includes(x))), group: /^(describe|suite)$/.test(m[1]) }];
	});
	const skippedGroups = blocks.filter((b) => b.group && b.skipped);
	return blocks.filter((b) => !b.group).map(({ group, ...t }) => ({ ...t, skipped: t.skipped || skippedGroups.some((g) => g.at < t.at && t.at < g.end) }));
}

/** The function or constant of that name, with the comments above it, if the file declares it once. */
function declarationOf(source, name) {
	const found = [...source.matchAll(new RegExp(`^[ \\t]*(?:(?:pub|export|async) )*(?:fn|function|const) ${name}\\b`, 'gm'))];
	if (found.length !== 1) return undefined;
	const above = /(?:(?<=^|\n)[ \t]*\/\/[^\n]*\n)*$/.exec(source.slice(0, found[0].index));
	return { at: above.index, end: endOf(source, found[0].index) };
}

/** Whether code uses a name, comments and strings aside. */
const uses = (code, name) => new RegExp(`\\b${name}\\b`).test(withoutLineComments(code).replace(/"(?:\\.|[^"\\\n])*"/g, '""'));

/** The value of a numeric constant, if the file declares it once. */
function constantIn(text, name) {
	const declared = [...withoutLineComments(text).matchAll(new RegExp(`\\bconst ${name}\\b(?:: f64)? = ([^;]+);`, 'g'))];
	return declared.length === 1 && /^-?\d[\d_.]*(?:[eE][-+]?\d+)?$/.test(declared[0][1]) ? Number(declared[0][1].replaceAll('_', '')) : undefined;
}

/**
 * The numbers written in a piece of code, without signs. `toBeCloseTo(x, 10)` also
 * counts as the 5e-11 it allows, and a constant in capitals as the number that
 * `text`, the whole file, gives it.
 */
function numbersIn(code, text = '') {
	const numbers = [...code.matchAll(/(?<![\w.])\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][-+]?\d+)?(?:_?f64)?(?!\w)/g)].map((m) => Number(m[0].replace(/_?f64$/, '').replaceAll('_', '')));
	for (const m of code.matchAll(/toBeCloseTo\(.*,\s*(\d+)\)/g)) numbers.push(0.5 * 10 ** -Number(m[1]));
	for (const m of code.matchAll(/(?<!const )\b[A-Z][A-Z0-9_]*\b/g)) {
		const value = constantIn(text, m[0]);
		if (value !== undefined) numbers.push(value);
	}
	return numbers;
}

/**
 * The `// tolerance <family>/<comparison>: 1e-8` markers in a text. Each stands
 * above the statement that has the number, so a tolerance cannot be changed in
 * the code alone. `1e-8 x2` says that the statement has it twice, and `0` stands
 * above a test for equality. Markers for several comparisons may stand together.
 */
export function markersIn(text) {
	const lines = text.split('\n');
	let at = 0;
	return lines.flatMap((line, i) => {
		const start = at;
		at += line.length + 1;
		const m = /^\s*\/\/ tolerance ([\w.-]+\/[\w.-]+): (.+)$/.exec(line);
		if (!m) return [];
		let statement = '';
		let end = at;
		for (const next of lines.slice(i + 1)) {
			const code = withoutLineComment(next).trimEnd();
			statement += `${code}\n`;
			end += next.length + 1;
			if (/[;{}]$/.test(code)) break;
		}
		const wanted = m[2].split(',').map((v) => {
			const [, number, times] = /^\s*(\S+)(?: x(\d+))?\s*$/.exec(v) ?? [];
			return { value: number === undefined ? NaN : Number(number), times: Number(times ?? 1) };
		});
		const written = numbersIn(statement, text);
		// An assertion message is not evidence of equality. Ignore quoted
		// text and block comments before looking at the matcher.
		const code = statement.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\//g, ' ');
		const boolean = /\b(?:toEqual|toBe)\s*\(\s*(?:\(\s*)*(?:true|false)\s*(?:\)\s*)*,?\s*\)/.test(code);
		const exact = /\b(toEqual|toBe|assert_eq!|assert\.equal)\(/.test(code) && (!boolean || code.includes('==='));
		const missing = wanted.filter(({ value, times }, index) => {
			// Repeated limits in one statement must use xN. One equality counts once.
			if (times < 1 || wanted.slice(0, index).some((w) => same(w.value, value))) return true;
			return value === 0 ? !exact || times !== 1 : written.filter((w) => same(value, w)).length !== times;
		});
		return [{ id: m[1], at: start, end, limits: wanted, missing: missing.map((w) => w.value) }];
	});
}

/** The limits in a piece of code: what stands after `<`, and in toBeLessThan and toBeCloseTo. */
const limitsIn = (code, text) => [...code.matchAll(/<=?\s*([\w.+-]+)|toBeLessThan(?:OrEqual)?\(([^()]*)|toBeCloseTo\(.*,\s*\d+\)/g)].flatMap((m) => numbersIn(m[1] ?? m[2] ?? m[0], text));

// ---- the check ------------------------------------------------------------------

export function check(rootDir) {
	const root = realpathSync(rootDir);
	const files = repositoryFiles(root);
	const present = new Set(files);
	const isPath = (path) => present.has(path) || files.some((f) => f.startsWith(`${path}/`));
	const text = (path) => readFileSync(join(root, path), 'utf8');
	const sha256 = (path) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex');

	const problems = [];
	const gaps = [];
	const problem = (where, what) => void problems.push(`${where}: ${what}`);
	const readJson = (path) => {
		try {
			return JSON.parse(text(path));
		} catch (err) {
			problem(path, `cannot be read as JSON: ${err.message}`);
			return undefined;
		}
	};

	/** Report fields that are missing, of the wrong form, or unknown. `shape` maps a field to [test, what it must be, optional?]. */
	function fields(where, value, shape) {
		if (!isObject(value)) {
			problem(where, 'must be an object');
			return false;
		}
		let ok = true;
		for (const [field, [test, want, optional]] of Object.entries(shape)) {
			if (value[field] === undefined ? optional : test(value[field])) continue;
			problem(`${where}.${field}`, value[field] === undefined ? `missing: ${want}` : `must be ${want}`);
			ok = false;
		}
		for (const field of Object.keys(value)) {
			if (field in shape) continue;
			problem(`${where}.${field}`, 'is not a field of the record (validation/README.md)');
			ok = false;
		}
		return ok;
	}

	// ---- records ----------------------------------------------------------------

	const families = [...new Set(files.filter((f) => /^validation\/[^/]+\//.test(f)).map((f) => f.split('/')[1]))];
	const records = new Map();
	for (const family of families) {
		const path = `validation/${family}/validation.json`;
		if (!present.has(path)) {
			problem(`validation/${family}`, 'has no validation.json');
			continue;
		}
		const record = readJson(path);
		const ok = record !== undefined && fields(family, record, {
			format: [(v) => v === 1, 'the number 1'],
			family: [(v) => v === family, `"${family}", the name of its directory`],
			golden: [isObject, 'a map from each golden file to its SHA-256', true],
			rebuild: [isObject, 'the commands and the script that make the golden files', true],
			wasm_check: [isObject, 'the commands and the script that check the WebAssembly module', true],
			runtime_dependencies: [Array.isArray, 'a list of { name, decision }', true],
			models: [listOf(isObject), 'a list with at least one model']
		});
		// A record that is not in shape would only repeat itself in the checks below.
		records.set(family, ok ? record : undefined);
	}
	const valid = [...records].filter(([, record]) => record);

	// Which code belongs to which record.
	const covered = valid.flatMap(([family, record]) => record.models.flatMap((m) => (Array.isArray(m.code) ? m.code.map((code) => ({ family, code })) : [])));
	/** Families whose record lists this file or directory. Unreadable records are reported once, above. */
	const ownersOf = (path) => covered.filter(({ code }) => path === code || path.startsWith(`${code}/`)).map((c) => c.family);

	// Crates. A crate that builds a cdylib is a model; `cargo metadata` reads the workspace members.
	let crates = [];
	try {
		const out = execFileSync('cargo', ['metadata', '--no-deps', '--offline', '--format-version', '1', '--manifest-path', join(root, 'Cargo.toml')], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
		crates = JSON.parse(out).packages.filter((p) => p.targets.some((t) => t.crate_types.includes('cdylib')));
	} catch (err) {
		problem('Cargo.toml', `cargo metadata failed: ${String(err.stderr || err.message).trim()}`);
	}
	const familiesWithCrate = new Set();
	for (const crate of crates) {
		const path = relative(root, dirname(crate.manifest_path)).replaceAll('\\', '/');
		const family = /^crates\/wdm-([a-z0-9-]+)$/.exec(path)?.[1];
		if (!family || crate.name !== `wdm-${family}`) {
			problem(crate.name, `builds a cdylib, so it is a model and must be crates/wdm-<family> with that name; it is ${path}`);
			continue;
		}
		familiesWithCrate.add(family);
		if (!records.has(family)) problem(crate.name, `has no record: validation/${family}/validation.json is missing`);
		else if (records.get(family) && !ownersOf(path).includes(family)) problem(crate.name, `no model in validation/${family}/validation.json lists ${path} in its code`);
		if (!present.has(`validation/${family}/README.md`)) problem(crate.name, `validation/${family}/README.md is missing`);

		// AGENTS.md rule 6. cargo gives a runtime dependency no kind.
		const allowed = (records.get(family)?.runtime_dependencies ?? []).map((d, i) => {
			const where = `${family}.runtime_dependencies[${i}]`;
			if (!fields(where, d, { name: [isText, 'the name of the crate'], decision: [isText, 'the decision in docs/PLAN.md section 11 that allows it'] })) return d?.name;
			const decisions = /^## 11\.[\s\S]*?(?=^## 12\.)/m.exec(text('docs/PLAN.md'))?.[0] ?? '';
			// A decision has at least two table rows above it, the header and separator.
			const named = decisions.split('\n').some((line, i, lines) =>
				line.startsWith('|') && lines[i - 1]?.startsWith('|') && lines[i - 2]?.startsWith('|') && line.split('|')[1].trim() === d.decision.trim()
			);
			if (!named) problem(`${where}.decision`, `"${d.decision}" is not in the first column of a table in docs/PLAN.md section 11`);
			return d.name;
		});
		const runtime = [...new Set(crate.dependencies.filter((d) => d.kind === null).map((d) => d.name))];
		for (const name of runtime) if (!allowed.includes(name)) problem(crate.name, `runtime dependency ${name}: a model crate has none (AGENTS.md rule 6) unless runtime_dependencies in its record cites a decision`);
		for (const name of allowed) if (!runtime.includes(name)) problem(`${family}.runtime_dependencies`, `${crate.name} does not depend on ${name}`);
	}

	// Models written in TypeScript, and the app's side of the crates.
	const appModels = [...new Set(files.filter((f) => /^app\/src\/lib\/models\/[^/]+\//.test(f)).map((f) => f.split('/').slice(0, 5).join('/')))];
	for (const path of [...appModels, ...CALCULATORS]) {
		if (!isPath(path)) problem(path, 'is listed in CALCULATORS in validation/check.mjs but does not exist');
		else if (ownersOf(path).length === 0) problem(path, 'has no record: no model in a validation/<family>/validation.json lists it in its code');
	}

	// Golden files: each listed with its hash, and each used.
	const golden = new Map();
	for (const family of families) {
		const own = files.filter((f) => f.startsWith(`validation/${family}/`) && !NOT_GOLDEN.test(f.slice(`validation/${family}/`.length)));
		const record = records.get(family);
		if (!record) continue;
		const listed = Object.entries(record.golden ?? {});
		for (const [path, hash] of listed) {
			golden.set(path, { family, used: false });
			const where = `${family}.golden`;
			if (!path.startsWith(`validation/${family}/`)) problem(where, `${path} is not in validation/${family}/`);
			else if (!present.has(path)) problem(where, `${path} is missing`);
			else if (sha256(path) !== hash) problem(where, `${path} does not have the recorded SHA-256`);
		}
		for (const path of own) if (!golden.has(path)) problem(`${family}.golden`, `${path} is not listed`);

		const command = { commands: [listOf(isText), 'a list of commands'], script: [isText, 'the file that the commands run'] };
		for (const [field, needed, why] of [
			['rebuild', listed.length > 0, 'the record lists golden files'],
			['wasm_check', familiesWithCrate.has(family), 'the model is a crate']
		]) {
			const where = `${family}.${field}`;
			const value = record[field];
			if (value === undefined) {
				if (needed) problem(where, `missing: ${why}`);
			} else if (fields(where, value, command)) {
				if (!present.has(value.script)) problem(`${where}.script`, `${value.script} does not exist`);
				if (!value.commands.some((c) => c.includes(posix.basename(value.script)))) problem(`${where}.commands`, `none runs ${value.script}`);
			}
		}
	}

	// Models and their comparisons.
	const modelIds = new Set();
	const comparisonIds = new Set();
	const testFiles = new Map();
	/** The markers that a test in a record holds, by file and place. */
	const tied = new Set();
	let models = 0;
	let comparisons = 0;

	function checkReference(where, c) {
		const r = c.reference;
		const shapes = {
			software: {
				name: [isText, 'the name of the package'],
				version: [isText, 'the exact version the numbers were made with'],
				url: [isText, 'its address'],
				licence: [isText, 'its licence, as an SPDX identifier']
			},
			publication: {
				title: [isText, 'the title'],
				doi: [(v) => /^10\.\d{4,}\/\S+$/.test(v), 'a DOI without an address', true],
				url: [isText, 'the address, if there is no DOI', true],
				accessed: [(v) => /^\d{4}-\d\d-\d\d$/.test(v), 'the day the address was read', true],
				table: [isText, 'the table, figure or section with the numbers']
			},
			solution: {
				title: [isText, 'what is solved, and how'],
				doi: [(v) => /^10\.\d{4,}\/\S+$/.test(v), 'a DOI without an address', true]
			}
		};
		const shape = shapes[r.kind];
		if (!shape) return problem(`${where}.reference.kind`, `must be one of ${Object.keys(shapes).join(', ')}`);
		if (!fields(`${where}.reference`, r, { kind: [isText, 'the kind'], ...shape })) return;
		if (r.kind === 'publication') {
			if (!r.doi && !(r.url && r.accessed)) problem(`${where}.reference.doi`, 'missing: give a DOI, or the address and the day it was read');
			if (!c.values) problem(`${where}.values`, 'missing: the published numbers that the test quotes');
		}
		if (r.kind === 'software' && !c.golden && !c.values) problem(`${where}.golden`, 'missing: give the golden files, or the values that the test quotes');
	}

	/** The tests of one comparison: each exists, runs, and holds the tolerances in the record. */
	function checkTests(where, id, c) {
		const recorded = c.tolerances.map((t) => t.value);
		const all = [];
		c.tests.forEach((t, i) => {
			const at = `${where}.tests[${i}]`;
			if (!fields(at, t, {
				file: [isText, 'the file of the test'],
				name: [isText, 'the name of the test', true],
				command: [isText, 'the command, for a script that compares and exits non-zero', true],
				through: [listOf(isText), 'the functions and constants of the file that the test takes its limits from', true],
				tolerances: [listOf(isNumber), 'the tolerances that it holds, if they are not all', true],
				counts: [listOf((v) => Number.isSafeInteger(v) && v > 0), 'a positive count for each tolerance of the test', true]
			})) return;
			if (!t.name === !t.command) return problem(at, 'needs a name or a command, and not both');
			if (!present.has(t.file)) return problem(`${at}.file`, `${t.file} does not exist`);
			if (!testFiles.has(t.file)) testFiles.set(t.file, text(t.file));
			const source = withoutBlockComments(testFiles.get(t.file));
			// The parts of the file that belong to this test.
			const parts = [];
			if (t.command) {
				if (!t.command.includes(t.file)) return problem(`${at}.command`, `does not run ${t.file}`);
				parts.push({ at: 0, end: source.length });
			} else {
				const test = testsIn(t.file, source).find((x) => x.name === t.name);
				if (!test) return problem(`${at}.name`, `${t.file} has no test "${t.name}"`);
				if (test.skipped && !c.by_hand) problem(`${at}.name`, `"${t.name}" is skipped in an ordinary run: say why in by_hand`);
				parts.push(test);
			}
			const who = `${t.name ? `test "${t.name}"` : 'the script'} in ${t.file}`;
			const inParts = (m) => parts.some((p) => p.at <= m.at && m.at < p.end);
			for (const name of t.through ?? []) {
				const declaration = declarationOf(source, name);
				if (!declaration) problem(`${at}.through`, `${t.file} does not declare ${name} once, as a function or a constant`);
				else if (!parts.some((p) => uses(source.slice(p.at, p.end), name))) problem(`${at}.through`, `${who} does not use ${name}`);
				else parts.push(declaration);
			}
			const markers = markersIn(source);
			const own = markers.filter((m) => m.id === id && inParts(m));
			for (const m of own) tied.add(`${t.file} ${m.at}`);
			const limits = own.flatMap((m) => m.limits);
			const held = limits.map((l) => l.value);
			all.push(...held);
			const tolerances = t.tolerances ?? recorded;
			if (t.counts && t.counts.length !== tolerances.length) problem(`${at}.counts`, 'needs one count for each tolerance of the test');
			for (const v of tolerances) if (!recorded.some((w) => same(v, w))) problem(`${at}.tolerances`, `${v} is not a tolerance of the comparison`);
			if (!sameSet(held, tolerances)) problem(`${where}.tolerances`, `the record says ${tolerances.join(', ')}, but ${who} holds ${held.join(', ') || 'none that is marked'}`);
			else tolerances.forEach((v, k) => {
				const expected = t.counts?.[k] ?? 1;
				const actual = limits.reduce((sum, l) => same(v, l.value) ? sum + l.times : sum, 0);
				if (actual !== expected) problem(`${where}.tolerances`, `the record says ${v} x${expected}, but ${who} holds ${v} x${actual}`);
			});
			// A recorded tolerance that limits something in the test, and has no marker.
			const rest = markers.reduce((code, m) => code.slice(0, m.at) + code.slice(m.at, m.end).replace(/[^\n]/g, ' ') + code.slice(m.end), source);
			for (const part of parts) {
				const unmarked = limitsIn(withoutLineComments(rest.slice(part.at, part.end)), source).filter((v) => v !== 0 && recorded.some((w) => same(v, w)));
				for (const v of new Set(unmarked)) problem(`${where}.tolerances`, `${who} has a limit of ${v} without a marker`);
			}
		});
		for (const v of recorded) if (!all.some((w) => same(v, w))) problem(`${where}.tolerances`, `no test holds ${v}`);
	}

	function checkComparison(where, family, c) {
		if (!fields(where, c, {
			id: [(v) => typeof v === 'string' && /^[\w.-]+$/.test(v), 'letters, digits, dots and hyphens'],
			compares: [isText, 'what is compared'],
			reference: [isObject, 'what it is compared with'],
			tolerances: [listOf(isObject), 'a list with at least one tolerance'],
			golden: [listOf(isText), 'paths of golden files', true],
			values: [listOf(isNumber), 'the published numbers', true],
			values_from: [isText, 'the pack file with the values, if the test reads them there', true],
			tests: [listOf(isObject), 'a list with at least one test'],
			by_hand: [isText, 'why an ordinary test run leaves it out', true]
		})) return;
		const id = `${family}/${c.id}`;
		if (comparisonIds.has(id)) problem(`${where}.id`, `${c.id} is used twice`);
		comparisonIds.add(id);
		comparisons += 1;
		checkReference(where, c);
		for (const path of c.golden ?? []) {
			if (golden.has(path)) golden.get(path).used = true;
			else problem(`${where}.golden`, `${path} is not a listed golden file`);
		}
		const sound = c.tolerances.map((t, i) => fields(`${where}.tolerances[${i}]`, t, {
			value: [(v) => isNumber(v) && v >= 0, 'a number, 0 for equality'],
			measure: [isText, 'what the number limits, with its unit'],
			why: [isText, 'the reason for it']
		}));
		if (sound.every(Boolean)) checkTests(where, id, c);
		if (c.values_from && !c.values) problem(`${where}.values`, 'missing: values_from says where they are');
		if (c.values_from && !present.has(c.values_from)) problem(`${where}.values_from`, `${c.values_from} does not exist`);
		else if (c.values) {
			const places = c.values_from ? [c.values_from] : c.tests.map((t) => t.file).filter((f) => present.has(f));
			const written = places.flatMap((f) => numbersIn(withoutLineComments(text(f))));
			for (const v of c.values) if (!written.some((w) => same(Math.abs(v), w))) problem(`${where}.values`, `${v} is not in ${places.join(' or ')}`);
		}
	}

	for (const [family, record] of valid) {
		record.models.forEach((m, i) => {
			models += 1;
			const where = `${family}/${isText(m.id) ? m.id : `models[${i}]`}`;
			if (!fields(where, m, {
				id: [isText, 'an id'],
				name: [isText, 'the name'],
				code: [listOf(isText), 'the files and directories of the model'],
				knowledge: [isObject, 'its Model entry, or the reason why there is none'],
				outputs: [listOf(isObject), 'what the model gives and of which kind'],
				comparisons: [Array.isArray, 'a list, empty only with a gap'],
				gaps: [listOf(isObject), 'comparisons that are missing, each with its issue', true]
			})) return;
			if (modelIds.has(m.id)) problem(`${where}.id`, `${m.id} is used twice`);
			modelIds.add(m.id);
			for (const path of m.code) if (!isPath(path)) problem(`${where}.code`, `${path} does not exist`);

			if (fields(`${where}.knowledge`, m.knowledge, {
				model: [isText, 'the id of an entry in knowledge/entries/models/', true],
				note: [isText, 'how the entry and the code differ', true],
				none: [isText, 'why there is no entry', true]
			})) {
				const path = `knowledge/entries/models/${m.knowledge.model}.json`;
				if (!m.knowledge.model === !m.knowledge.none) problem(`${where}.knowledge`, 'needs either model, the id of an entry, or none, the reason why there is no entry');
				else if (m.knowledge.model && !present.has(path)) problem(`${where}.knowledge.model`, `${path} does not exist`);
				else if (m.knowledge.model && readJson(path)?.type !== 'Model') problem(`${where}.knowledge.model`, `${path} is not a Model`);
			}
			m.outputs.forEach((o, k) => fields(`${where}.outputs[${k}]`, o, { what: [isText, 'the output'], kind: [(v) => KINDS.includes(v), `one of ${KINDS.join(', ')}`] }));
			m.comparisons.forEach((c, k) => checkComparison(`${where}.comparisons${isText(c?.id) ? `.${c.id}` : `[${k}]`}`, family, c));
			for (const [k, gap] of (m.gaps ?? []).entries()) {
				if (fields(`${where}.gaps[${k}]`, gap, { missing: [isText, 'the comparison that is missing'], issue: [(v) => Number.isInteger(v) && v > 0, 'the number of an issue'] })) gaps.push(`${where}: ${gap.missing} (#${gap.issue})`);
			}
			if (!m.gaps && !m.comparisons.some((c) => !c?.by_hand)) problem(`${where}.comparisons`, 'none runs in an ordinary test run: add one, or mark the gap with the number of its issue');
		});
	}
	for (const [path, { family, used }] of golden) if (!used) problem(`${family}.golden`, `${path} is used by no comparison`);
	// A tolerance in the code that no record knows, or that is not the number beside it.
	for (const [file, source] of testFiles) {
		for (const marker of markersIn(withoutBlockComments(source))) {
			if (!comparisonIds.has(marker.id)) problem(file, `marks a tolerance for ${marker.id}, which is in no record`);
			else if (!tied.has(`${file} ${marker.at}`)) problem(file, `marks a tolerance for ${marker.id} outside the tests that its record names`);
			for (const v of marker.missing) problem(marker.id, `tolerance: the marker in ${file} says ${v}, and the statement it marks does not hold it, or not that many times`);
		}
	}

	// ---- packs --------------------------------------------------------------------

	const manifests = files.filter((f) => /^(packs|app\/static)\/(.*\/)?manifest\.json$/.test(f));
	const packDirs = manifests.map((f) => posix.dirname(f));
	/** The pack a file belongs to: the nearest manifest above it. */
	const packOf = (file) => packDirs.filter((dir) => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0];
	let packFiles = 0;
	for (const path of manifests) {
		const dir = posix.dirname(path);
		const manifest = readJson(path);
		if (manifest === undefined) continue;
		// The shapes that listFiles in app/src/lib/packs/verified.ts knows.
		const entries = manifest?.files ?? manifest?.parts;
		if (!Array.isArray(entries) || entries.length === 0) {
			problem(path, 'lists no files');
			continue;
		}
		const listed = new Set();
		for (const [i, entry] of entries.entries()) {
			const name = entry?.path ?? entry?.file;
			if (!isText(name)) {
				problem(path, `entry ${i} has no path`);
				continue;
			}
			// As the app resolves it, where `%2e%2e` leaves the directory too.
			const base = 'https://pack.test/a/b/';
			let plain = false;
			try {
				const url = new URL(name, base);
				plain = url.href.startsWith(base) && decodeURIComponent(url.href) === base + name;
			} catch {
				// Not a path at all.
			}
			if (!plain || posix.normalize(name) !== name) {
				problem(path, `${name}: is not a plain path inside the pack's directory`);
				continue;
			}
			if (listed.has(name)) problem(path, `${name}: is listed twice`);
			listed.add(name);
			packFiles += 1;
			const file = `${dir}/${name}`;
			if (!present.has(file) || !lstatSync(join(root, file)).isFile()) {
				problem(path, `${name}: is listed, but is not a file of the repository`);
				continue;
			}
			if (!SHA256.test(entry.sha256)) problem(path, `${name}: has no SHA-256`);
			else if (sha256(file) !== entry.sha256) problem(path, `${name}: does not have the SHA-256 in the manifest`);
			if (!Number.isInteger(entry.bytes)) problem(path, `${name}: has no size in bytes`);
			else if (lstatSync(join(root, file)).size !== entry.bytes) problem(path, `${name}: does not have the size in the manifest`);
		}
		for (const file of files) {
			if (packOf(file) !== dir) continue;
			const name = file.slice(dir.length + 1);
			if (!listed.has(name) && name !== 'manifest.json' && name !== 'README.md') problem(path, `${name}: is in the pack's directory but not listed`);
		}
	}
	for (const dir of new Set(files.map((f) => /^(?:packs|app\/static\/packs)\/[^/]+(?=\/)/.exec(f)?.[0]).filter(Boolean))) {
		if (!packDirs.some((d) => d === dir || d.startsWith(`${dir}/`))) problem(dir, 'has no manifest.json');
	}

	// ---- bundles --------------------------------------------------------------------

	const inBundles = files.filter((f) => /^app\/static\/bundles\/[^/]+$/.test(f));
	const reports = inBundles.filter((f) => f.endsWith('.json'));
	for (const path of reports) {
		const report = readJson(path);
		if (report === undefined) continue;
		const bundle = path.replace(/\.json$/, '.rl');
		if (report?.bundle !== posix.basename(bundle)) problem(path, `bundle must be ${posix.basename(bundle)}`);
		if (!present.has(bundle)) problem(path, `${bundle} is missing`);
		else {
			if (sha256(bundle) !== report?.sha256) problem(path, `${posix.basename(bundle)} does not have the SHA-256 in the report`);
			if (lstatSync(join(root, bundle)).size !== report?.bytes) problem(path, `${posix.basename(bundle)} does not have the size in the report`);
		}
	}
	for (const path of inBundles) if (path.endsWith('.rl') && !present.has(path.replace(/\.rl$/, '.json'))) problem(path, 'has no report');

	return { problems, gaps, counts: { models, comparisons, golden: golden.size, manifests: manifests.length, packFiles, bundles: reports.length } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const { problems, gaps, counts } = check(process.argv[2] ? resolve(process.argv[2]) : join(dirname(fileURLToPath(import.meta.url)), '..'));
	for (const p of problems) console.log(p);
	if (gaps.length > 0) console.log(`Comparisons that are missing, by their issue:\n${gaps.map((g) => `  ${g}`).join('\n')}`);
	console.log(`${counts.models} models with ${counts.comparisons} comparisons, ${counts.golden} golden files, ${counts.manifests} manifests, ${counts.packFiles} pack files and ${counts.bundles} bundles checked`);
	if (problems.length > 0) {
		console.log(`${problems.length} problem(s)`);
		process.exitCode = 1;
	}
}
