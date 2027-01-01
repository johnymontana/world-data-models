// What the entries in this repository have to say beyond the rules of the
// format: omissions that are valid JSON and still mislead a reader.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TYPES } from '../core/index.mjs';

const entries = (type) => {
	const dir = join(import.meta.dirname, '..', 'entries', TYPES[type].dir);
	return readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
};
const claim = (id) => entries('Claim').find((entry) => entry.id === id);

test('every scenario says what it is and what it is for', () => {
	for (const { id, design, framing } of entries('Scenario')) assert.ok(design && framing, id);
});

test('a scenario does not call CO2 emissions just CO2', () => {
	const bare = /CO2 (?:roughly |then )*(?:doubles?|stays?|falls?|rises?|goes|remains?|declines?)\b/;
	for (const { id, design, framing } of entries('Scenario')) assert.doesNotMatch(`${design} ${framing}`, bare, id);
});

test('every model says what it is calibrated to and what it was checked against, or that this is not recorded', () => {
	for (const { id, summary } of entries('Model')) {
		assert.match(summary, /calibrat|tuned|fitted/i, `${id}: calibration`);
		assert.match(summary, /\bcheck|\btested|compar/i, `${id}: validation`);
	}
});

test('confidence that a quoted passage states is in the claim too', () => {
	for (const entry of entries('Claim')) {
		const said = [entry.statement, ...(entry.confidence ?? []), ...(entry.quantity?.ranges ?? []).flatMap((range) => range.confidence ?? [])].join(' ');
		for (const { quote = '' } of entry.supported_by) {
			for (const [term] of quote.matchAll(/(?:very )?(?:low|medium|high) confidence/g)) assert.ok(said.includes(term), `${entry.id}: ${term}`);
		}
	}
});

// Each of these was once wrong or incomplete. The values are those of the source.
test('DICE-2023 damages are the total, not the first of three parts', () => {
	assert.equal(claim('dice-2023-damages-at-3-degrees').quantity.value, 3.1); // section 3.3
});
test('the two sentences of WG3 C.1.3 keep their own confidence', () => {
	assert.deepEqual(claim('ar6-wg3-ssp585-reversal').confidence, ['medium confidence']);
	assert.deepEqual(claim('ar6-wg3-above-4-current-policies').confidence, ['high confidence']);
	assert.doesNotMatch(claim('ar6-wg3-ssp585-reversal').statement, /sensitivity/);
});
test('hot extremes come with their ranges (AR6 WG1, Figure SPM.6)', () => {
	for (const [level, value, low, high] of [['1-5', 8.6, 4.3, 10.7], ['2-0', 13.9, 6.9, 16.6], ['4-0', 39.2, 27, 41.4]]) {
		const { quantity, confidence } = claim(`ar6-hot-extremes-50-year-${level}`);
		assert.deepEqual([quantity.value, quantity.ranges[0].low, quantity.ranges[0].high, ...confidence], [value, low, high, 'likely']);
	}
});
test('permafrost release carries the low confidence of its assessment', () => {
	assert.deepEqual(claim('ar6-permafrost-co2').confidence, ['low confidence']);
});
test('the 2026 sensitivity synthesis is not presented as independent of the 2020 one', () => {
	const { summary } = entries('OpenQuestion').find((entry) => entry.id === 'how-sensitive-is-the-climate');
	assert.doesNotMatch(summary.replace(/not independent/g, ''), /independent/);
});

test('every experiment is the page of the same name in the app', () => {
	const pages = readdirSync(join(import.meta.dirname, '..', '..', 'app', 'src', 'lib', 'experiments'), { withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => item.name);
	// An id names one entry, so an experiment cannot have that of its question; the address leaves the prefix out.
	assert.deepEqual(entries('Experiment').map(({ id }) => id.replace(/^experiment-/, '')).sort(), pages.sort());
	for (const { id } of entries('Experiment')) assert.match(id, /^experiment-/);
});
