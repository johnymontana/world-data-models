// Check the audit records beside this file, their status lists and the list of
// open items. README.md describes the three formats.
//
//   node docs/audits/check.mjs [directory]
//
// Prints one line per file, then the problems. Exits 1 if there are any.
// Needs Node 22 and nothing else. It checks the form and the counts, not
// whether a statement is true.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEVERITIES = ['high', 'medium', 'low'];
/** Written before records named the commit they audited, and kept as it was. */
const WITHOUT_COMMIT = ['2027-01-01-phase-0.json'];

const REPOSITORY = String.raw`https:\/\/github\.com\/[\w.-]+\/[\w.-]+`;
const PULL = new RegExp(String.raw`\]\(${REPOSITORY}\/pull\/\d+\)`);
const ISSUE = new RegExp(String.raw`\]\(${REPOSITORY}\/issues\/\d+\)`);
/** What each state has to bring. A state is written "Fixed: …", "Open: …" or "Accepted: …". */
const STATES = {
	Fixed: { has: (text) => PULL.test(text), needs: 'a link to the pull request' },
	Open: { has: (text) => ISSUE.test(text), needs: 'a link to an issue' },
	Accepted: { has: (text) => /\p{L}{2}.* /u.test(text), needs: 'a reason' }
};

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is wrong with a parsed record, as sentences. */
export function checkRecord(record, { needsCommit = true } = {}) {
	const problems = [];
	if (!Array.isArray(record) || record.length === 0) return ['a record is an array with one object per area'];
	const areas = new Set();
	const ids = new Set();
	record.forEach((area, index) => {
		if (!isObject(area)) return problems.push(`area ${index + 1} is not an object`);
		const name = isText(area.area) ? area.area : `area ${index + 1}`;
		if (!isText(area.area)) problems.push(`${name}: no "area"`);
		else if (areas.has(name)) problems.push(`${name}: listed twice`);
		areas.add(name);
		if ('commit' in area || needsCommit) {
			if (!/^[0-9a-f]{40}$/.test(area.commit)) problems.push(`${name}: "commit" is not the full hash of the audited commit`);
		}
		for (const list of ['tried', 'not_covered']) {
			if (!Array.isArray(area[list]) || area[list].length === 0 || !area[list].every(isText)) problems.push(`${name}: "${list}" is not a list of sentences`);
		}
		if (!Array.isArray(area.findings)) return problems.push(`${name}: no list of "findings"`);
		area.findings.forEach((finding, at) => {
			if (!isObject(finding)) return problems.push(`${name}: finding ${at + 1} is not an object`);
			const where = `${name}, ${isText(finding.id) ? finding.id : `finding ${at + 1}`}`;
			for (const field of ['id', 'file', 'summary', 'failure_scenario', 'reproduction', 'suggested_fix']) {
				if (!isText(finding[field])) problems.push(`${where}: no "${field}"`);
			}
			if (isText(finding.id) && ids.has(finding.id)) problems.push(`${where}: the id is used twice`);
			ids.add(finding.id);
			if (!SEVERITIES.includes(finding.severity)) problems.push(`${where}: "severity" is not one of ${SEVERITIES.join(', ')}`);
			if ('line' in finding && !(Number.isInteger(finding.line) && finding.line > 0)) problems.push(`${where}: "line" is not a line number`);
			const check = finding.verification;
			if (!isObject(check)) return problems.push(`${where}: no "verification"`);
			if (check.id !== finding.id) problems.push(`${where}: its verification has another id`);
			if (!['confirmed', 'refuted'].includes(check.verdict)) problems.push(`${where}: "verdict" is not confirmed or refuted`);
			if (!isText(check.evidence)) problems.push(`${where}: its verification has no "evidence"`);
			if (('severity' in check || check.verdict === 'confirmed') && !SEVERITIES.includes(check.severity)) {
				problems.push(`${where}: the severity after the check is not one of ${SEVERITIES.join(', ')}`);
			}
		});
	});
	return problems;
}

/** The findings of a record that passed the check, with the second reviewer's verdict and severity. */
const verified = (record) => record.flatMap((area) => area.findings.map(({ id, verification }) => ({ id, verdict: verification.verdict, severity: verification.severity })));

/** How many findings, confirmed and refuted. */
export function countRecord(record) {
	const all = verified(record);
	const confirmed = all.filter((f) => f.verdict === 'confirmed').length;
	return { findings: all.length, confirmed, refuted: all.length - confirmed };
}

const OPEN_COLUMNS = 'Item | Stated in | State';
const CLOSED_COLUMNS = 'Item | Stated in | How';
const STATUS_COLUMNS = 'Finding | Severity | State | What shows it';

/**
 * The tables of a Markdown text: the column names as one string, and the body rows as arrays of cells.
 * GitHub also shows a row without its outer pipes, an indented one, and any line directly below a
 * table. Such lines are problems here, so that no row is left out without a word.
 */
function readTables(markdown) {
	const tables = [];
	const problems = [];
	let table = null;
	for (const raw of markdown.split('\n')) {
		const line = raw.trimEnd();
		// A pipe inside a cell is written \|.
		const parts = line.split(/(?<!\\)\|/);
		if (!/^\|.*(?<!\\)\|$/.test(line)) {
			if (parts.length > 1 || (table && line !== '')) problems.push(`not a table row that starts and ends with "|": "${line.trim()}"`);
			// The table goes on below such a line, as it does on GitHub.
			if (line === '') table = null;
			continue;
		}
		const cells = parts.slice(1, -1).map((cell) => cell.trim());
		if (!table) tables.push((table = { columns: cells.join(' | '), rows: [], lines: 1 }));
		else if (++table.lines > 2 || !cells.every((cell) => /^:?-+:?$/.test(cell))) table.rows.push(cells);
	}
	return { tables, problems };
}

const rowsOf = (tables, columns) => tables.filter((table) => table.columns === columns).flatMap((table) => table.rows);

/** A table with other columns would go unchecked, so it is a problem. */
const strangeTables = (tables, expected) => tables.filter((table) => !expected.includes(table.columns)).map((table) => `a table has the columns "${table.columns}", expected "${expected.join('" or "')}"`);

/** Split "Open: …" into its state, or say what is wrong with it. */
function readState(cell, allowed) {
	const name = allowed.find((state) => cell?.startsWith(`${state}: `));
	if (!name) return { problem: `its state does not start with ${allowed.map((state) => `"${state}: "`).join(' or ')}` };
	if (!STATES[name].has(cell.slice(name.length + 2))) return { problem: `"${name}" without ${STATES[name].needs}` };
	return { name };
}

const countStates = (names) => Object.fromEntries(Object.keys(STATES).map((state) => [state.toLowerCase(), names.filter((name) => name === state).length]));

/** Every confirmed finding of the record has one row, with a state that says enough. */
export function checkStatus(markdown, record) {
	const { tables, problems } = readTables(markdown);
	problems.push(...strangeTables(tables, [STATUS_COLUMNS]));
	const confirmed = new Map(verified(record).filter((f) => f.verdict === 'confirmed').map((f) => [f.id, f.severity]));
	const seen = new Set();
	const states = [];
	for (const [finding = '', severity, state, evidence] of rowsOf(tables, STATUS_COLUMNS)) {
		const id = finding.replaceAll('`', '');
		if (!confirmed.has(id)) problems.push(`${id}: not a confirmed finding of the record`);
		else if (severity !== confirmed.get(id)) problems.push(`${id}: the record says ${confirmed.get(id)}, the list ${severity}`);
		if (seen.has(id)) problems.push(`${id}: listed twice`);
		seen.add(id);
		const { name, problem } = readState(state, Object.keys(STATES));
		if (problem) problems.push(`${id}: ${problem}`);
		else states.push(name);
		if (!isText(evidence)) problems.push(`${id}: nothing in "What shows it"`);
	}
	for (const id of confirmed.keys()) if (!seen.has(id)) problems.push(`${id}: confirmed, and not in the list`);
	const counts = countStates(states);
	// The text states the counts as well: they must be these.
	const stated = `**${counts.fixed} fixed, ${counts.open} open, ${counts.accepted} accepted**`;
	if (problems.length === 0 && !markdown.replace(/\s+/g, ' ').includes(stated)) problems.push(`the text does not say ${stated}`);
	return { problems, counts };
}

/** Every open item says where it was stated, and is open with an issue or accepted with a reason. */
export function checkOpenItems(markdown) {
	const { tables, problems } = readTables(markdown);
	problems.push(...strangeTables(tables, [OPEN_COLUMNS, CLOSED_COLUMNS]));
	const states = [];
	for (const [item, stated, state] of rowsOf(tables, OPEN_COLUMNS)) {
		if (!isText(item) || !isText(stated)) problems.push(`"${item}": no item, or not where it was stated`);
		const { name, problem } = readState(state, ['Open', 'Accepted']);
		if (problem) problems.push(`"${item}": ${problem}`);
		else states.push(name);
	}
	const closed = rowsOf(tables, CLOSED_COLUMNS);
	for (const cells of closed) if (cells.length !== 3 || !cells.every(isText)) problems.push(`"${cells[0]}": a closed item says where it was stated and how it was closed`);
	if (states.length === 0 && problems.length === 0) problems.push('no table of open items');
	const { open, accepted } = countStates(states);
	return { problems, counts: { open, accepted, closed: closed.length } };
}

/** Paths of the machine a file was written on: temporary and home directories. */
export function machinePaths(text) {
	// Require a path boundary before the first slash, so a segment of a URL or repository path is left alone.
	const path = /(?<=^|[\s"'`([{<:=|])\/(?:tmp|root|home|Users)\/[^\s"'`)\]}>|]*/g;
	return [...new Set(text.match(path))];
}

/** Check a whole directory. Returns what was counted, one line per file, and the problems. */
export function checkDirectory(directory) {
	const lines = [];
	const problems = [];
	const report = (file, found) => problems.push(...found.map((problem) => `${file}: ${problem}`));
	const read = (file) => readFileSync(join(directory, file), 'utf8');
	const files = readdirSync(directory, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(directory, join(entry.parentPath, entry.name)))
		.sort();

	for (const file of files) report(file, machinePaths(read(file)).map((path) => `holds a path of the machine it was made on: ${path}`));

	const records = files.filter((file) => file.endsWith('.json'));
	if (records.length === 0) problems.push('no record found');
	for (const file of records) {
		let record;
		try {
			record = JSON.parse(read(file));
		} catch (error) {
			report(file, [`not JSON: ${error.message}`]);
			continue;
		}
		const found = checkRecord(record, { needsCommit: !WITHOUT_COMMIT.includes(file) });
		report(file, found);
		if (found.length > 0) continue;
		const { findings, confirmed, refuted } = countRecord(record);
		lines.push(`${file}: ${findings} findings, ${confirmed} confirmed, ${refuted} refuted`);

		const list = file.replace(/\.json$/, '.status.md');
		if (!existsSync(join(directory, list))) {
			report(file, [`no status list ${list}`]);
			continue;
		}
		const status = checkStatus(read(list), record);
		report(list, status.problems);
		const { fixed, open, accepted } = status.counts;
		lines.push(`${list}: ${fixed} fixed, ${open} open, ${accepted} accepted`);
	}
	for (const file of files.filter((name) => name.endsWith('.status.md'))) {
		if (!records.includes(file.replace(/\.status\.md$/, '.json'))) report(file, ['no record of this name']);
	}

	if (files.includes('open-items.md')) {
		const items = checkOpenItems(read('open-items.md'));
		report('open-items.md', items.problems);
		lines.push(`open-items.md: ${items.counts.open} open, ${items.counts.accepted} accepted, ${items.counts.closed} closed`);
	} else problems.push('no open-items.md');
	return { lines, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { lines, problems } = checkDirectory(resolve(process.argv[2] ?? HERE));
	for (const line of lines) console.log(line);
	for (const problem of problems) console.error(`problem: ${problem}`);
	if (problems.length > 0) process.exitCode = 1;
}
