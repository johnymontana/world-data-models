// node --test docs/audits/check.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDirectory, checkRecord, countRecord, machinePaths } from './check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'check.mjs');
const RECORD = '2027-01-01-phase-0.json';
const STATUS = '2027-01-01-phase-0.status.md';
const first = () => JSON.parse(readFileSync(join(here, RECORD), 'utf8'));

/** The problems found in a copy of this directory after `edit(read, write)` changed it. */
function problemsAfter(t, edit) {
	const copy = mkdtempSync(join(tmpdir(), 'audits-'));
	t.after(() => rmSync(copy, { recursive: true }));
	cpSync(here, copy, { recursive: true });
	const write = (file, text) => {
		const path = join(copy, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	};
	edit((file) => readFileSync(join(copy, file), 'utf8'), write);
	return checkDirectory(copy).problems;
}

/** Replace text that must be there, so that a test cannot pass by changing nothing. */
function replace(text, from, to) {
	assert.ok(text.includes(from), `not found: ${from}`);
	return text.replace(from, () => to);
}

test('the committed records and lists pass, from the command line too', () => {
	assert.deepEqual(checkDirectory(here).problems, []);
	const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /2027-01-01-phase-0\.json: 86 findings, 80 confirmed, 6 refuted/);
});

test('the first record lists 86 findings, 80 confirmed and 6 refuted', () => {
	assert.deepEqual(countRecord(first()), { findings: 86, confirmed: 80, refuted: 6 });
});

test('every required field is missed when it is gone', () => {
	const without = (change) => {
		const record = first();
		change(record);
		return checkRecord(record, { needsCommit: false });
	};
	for (const field of ['area', 'findings', 'tried', 'not_covered']) {
		const problems = without((record) => delete record[2][field]);
		assert.equal(problems.length, 1, field);
		assert.match(problems[0], new RegExp(`"${field}"`));
	}
	for (const field of ['id', 'severity', 'file', 'summary', 'failure_scenario', 'reproduction', 'suggested_fix', 'verification']) {
		const problems = without((record) => delete record[2].findings[0][field]);
		assert.ok(problems.some((problem) => problem.includes(`"${field}"`)), `${field}: ${problems}`);
	}
	for (const field of ['id', 'verdict', 'severity', 'evidence']) {
		assert.equal(without((record) => delete record[2].findings[0].verification[field]).length, 1, field);
	}
});

test('a copy of the record without a verification, reproduction or not_covered fails on the command line', (t) => {
	for (const [field, remove] of [
		['verification', (record) => delete record[0].findings[0].verification],
		['reproduction', (record) => delete record[0].findings[0].reproduction],
		['not_covered', (record) => delete record[0].not_covered]
	]) {
		const copy = mkdtempSync(join(tmpdir(), 'audits-'));
		t.after(() => rmSync(copy, { recursive: true }));
		cpSync(here, copy, { recursive: true });
		const record = first();
		remove(record);
		writeFileSync(join(copy, RECORD), JSON.stringify(record));
		const run = spawnSync(process.execPath, [script, copy], { encoding: 'utf8' });
		assert.equal(run.status, 1, field);
		assert.match(run.stderr, new RegExp(`${RECORD}: .*"${field}"`));
	}
});

test('an id is used once, and a later record names the audited commit', () => {
	const record = first();
	record[1].findings[0].id = record[1].findings[0].verification.id = record[0].findings[0].id;
	assert.match(checkRecord(record, { needsCommit: false }).join(), /used twice/);

	const later = first();
	assert.equal(checkRecord(later).length, later.length);
	for (const area of later) area.commit = '85c5b21'.padEnd(40, '0');
	assert.deepEqual(checkRecord(later), []);
});

test('a path of the machine is found in a record, a status list and the open items', (t) => {
	// Put together here, so that this file holds none itself.
	const path = (directory) => ['', directory, 'work', 'probe.mjs'].join('/');
	for (const [file, directory] of [[RECORD, 'tmp'], [STATUS, 'root'], ['open-items.md', 'home']]) {
		const problems = problemsAfter(t, (read, write) => {
			const text = read(file);
			write(file, file === RECORD ? replace(text, '"reproduction": "', `"reproduction": "node ${path(directory)} `) : `${text}\nSee ${path(directory)}.\n`);
		});
		assert.equal(problems.length, 1, `${file}: ${problems}`);
		assert.ok(problems[0].startsWith(file) && problems[0].includes(path(directory)), problems[0]);
	}
});

test('machine paths start at a boundary, including on macOS', () => {
	const path = ['', 'Users', 'a', 'b'].join('/');
	for (const text of [path, `See \`${path}\``, `[source](${path})`, JSON.stringify({ file: path }), `--file=${path}`]) {
		assert.deepEqual(machinePaths(text), [path], text);
	}
});

test('repository paths and URLs may contain the names of home and temporary directories', () => {
	for (const text of ['app/src/routes/home/+page.svelte', 'https://example.org/home/page', './tmp/file', 'app/src/home', 'https://example.org/rooted/tmpfile']) {
		assert.deepEqual(machinePaths(text), [], text);
	}
});

test('a path of the machine in a subdirectory is reported', (t) => {
	const file = join('sub', 'a.md');
	const path = ['', 'home', 'a', 'b'].join('/');
	const problems = problemsAfter(t, (_, write) => write(file, path));
	assert.deepEqual(problems, [`${file}: holds a path of the machine it was made on: ${path}`]);
});

test('a broken record in a subdirectory is reported', (t) => {
	const file = join('sub', 'b.json');
	const problems = problemsAfter(t, (_, write) => write(file, '{'));
	assert.equal(problems.length, 1);
	assert.ok(problems[0].startsWith(`${file}: not JSON:`), problems[0]);
});

test('a nested record must have its own status list and name the audited commit', (t) => {
	const file = join('sub', 'deeper', RECORD);
	const missingCommit = problemsAfter(t, (read, write) => write(file, read(RECORD)));
	assert.ok(missingCommit.some((problem) => problem.startsWith(file) && problem.includes('"commit"')));
	const missingList = problemsAfter(t, (_, write) => {
		const record = first();
		for (const area of record) area.commit = '0'.repeat(40);
		write(file, JSON.stringify(record));
	});
	assert.deepEqual(missingList, [`${file}: no status list ${join('sub', 'deeper', STATUS)}`]);
});

test('the status list has each confirmed finding once, with a state that says enough', (t) => {
	const row = (text, id) => text.split('\n').find((line) => line.startsWith(`| \`${id}\``));
	const id = 'js-result-double-free';
	const edit = (change) =>
		problemsAfter(t, (read, write) => {
			const text = read(STATUS);
			write(STATUS, replace(text, `${row(text, id)}\n`, change(row(text, id))));
		}).join('\n');

	assert.match(edit(() => ''), /js-result-double-free: confirmed, and not in the list/);
	assert.match(edit((line) => `${line}\n${line}\n`), /js-result-double-free: listed twice/);
	assert.match(edit((line) => `${line}\n${replace(line, id, 'exp-fallback-silent-on-linux')}\n`), /exp-fallback-silent-on-linux: not a confirmed finding/);
	assert.match(edit((line) => `${replace(line, '| medium |', '| low |')}\n`), /the record says medium, the list low/);
	const state = (to) => edit((line) => `${line.replace(/Fixed: [^|]*/, `${to} `)}\n`);
	assert.match(state('Fixed: in the spring'), /"Fixed" without a link to the pull request/);
	assert.match(state('Open: nobody knows'), /"Open" without a link to an issue/);
	assert.match(state('Accepted: '), /its state does not start with|"Accepted" without a reason/);
	assert.match(state('Done'), /its state does not start with/);
	// Allowed, but the counts in the text are then wrong.
	assert.match(state('Accepted: it does no harm'), /does not say \*\*79 fixed, 0 open, 1 accepted\*\*/);
});

test('an open item has an issue or a reason, and no table goes unchecked', (t) => {
	const add = (lines) => problemsAfter(t, (read, write) => write('open-items.md', `${read('open-items.md')}\n${lines}\n`)).join('\n');
	const head = '| Item | Stated in | State |\n| --- | --- | --- |\n';
	assert.match(add(`${head}| A gap | #2 | Open: soon |`), /"A gap": "Open" without a link to an issue/);
	assert.match(add(`${head}| A gap | #2 | Accepted: |`), /"A gap": its state does not start with/);
	assert.match(add(`${head}| A gap | | Accepted: it does no harm |`), /not where it was stated/);
	assert.match(add('| Item | State |\n| --- | --- |\n| A gap | |'), /a table has the columns "Item \| State"/);
});

test('a row that GitHub would show is never skipped', (t) => {
	const last = (text, heading) => text.slice(0, text.indexOf(heading)).trimEnd().split('\n').at(-1);
	const below = (row) => problemsAfter(t, (read, write) => {
		const text = read('open-items.md');
		const line = last(text, '\n## Closed');
		assert.ok(line.startsWith('| '), line);
		write('open-items.md', replace(text, line, `${line}\n${row}`));
	}).join('\n');
	const message = /open-items\.md: not a table row that starts and ends with "\|": "/;
	for (const row of ['A forgotten gap | #2 | soon |', '| A forgotten gap | #2 | soon', ' | A forgotten gap | #2 | soon |', 'A forgotten gap']) assert.match(below(row), message, row);
	assert.match(below('| - | - | - |'), /"-": its state does not start with/);

	const append = (file, lines) => problemsAfter(t, (read, write) => write(file, `${read(file)}\n${lines}\n`)).join('\n');
	const open = ['| Item | Stated in | State |', '| --- | --- | --- |', '| A gap | #2 | Open: soon |'];
	assert.match(append('open-items.md', open.map((line) => line.slice(2, -2)).join('\n')), message);
	assert.match(append('open-items.md', open.map((line) => ` ${line}`).join('\n')), message);
	assert.match(append(STATUS, 'Finding | Severity | State | What shows it\n--- | --- | --- | ---\n`x` | low | Done | nothing'), /status\.md: not a table row/);
	// Windows line ends are not a fault.
	assert.deepEqual(problemsAfter(t, (read, write) => write('open-items.md', read('open-items.md').replaceAll('\n', '\r\n'))), []);
});

test('a record needs its status list, and a status list its record', (t) => {
	const problems = problemsAfter(t, (read, write) => {
		const record = first();
		for (const area of record) area.commit = '0'.repeat(40);
		write('2027-02-01-models.json', JSON.stringify(record));
		write('2027-03-01-app.status.md', read(STATUS));
	});
	assert.deepEqual(problems, ['2027-02-01-models.json: no status list 2027-02-01-models.status.md', '2027-03-01-app.status.md: no record of this name']);
});
