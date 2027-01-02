import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build, records } from './build.mjs';

const here = new URL('../../app/static/packs/systems-world3/', import.meta.url);
const rows = records();

test('the transcribed inventory agrees with the packaged counts, contents and checksums', () => {
	const files = build();
	for (const [name, value] of files) {
		assert.equal(readFileSync(new URL(name, here), 'utf8'), value, name);
	}
	const manifest = JSON.parse(files.get('manifest.json'));
	// Appendix A 1–149, with the delay stages and their flows explicit.
	const inventory = { stock: 29, flow: 37, auxiliary: 110, constant: 55, table: 46 };
	assert.deepEqual(manifest.counts, inventory);
	const packed = files.get('nodes.SystemVariable.jsonl').trimEnd().split('\n').map((line) => JSON.parse(line));
	assert.deepEqual(packed, rows);
	for (const [kind, count] of Object.entries(inventory)) {
		assert.equal(packed.filter((v) => v.kind === kind).length, count, kind);
	}
	assert.equal(manifest.nodes, 1 + rows.length);
	const tables = rows.filter((v) => v.kind === 'table');
	assert.equal(tables.reduce((n, v) => n + v.x.length, 0), 370);
	assert.deepEqual([...new Set(rows.map((v) => v.sector))].sort(),
		['agriculture', 'capital', 'pollution', 'population', 'resources']);
	for (const table of tables) {
		assert.equal(table.x.length, table.y.length);
		assert.ok(table.x.every((value, i) => Number.isFinite(value) && (!i || value > table.x[i - 1])));
		assert.ok(table.y.every(Number.isFinite));
	}
});

for (const field of ['unit', 'sector', 'locator']) {
	test('the builder names a variable missing its ' + field, () => {
		for (const kind of ['stock', 'flow', 'auxiliary', 'table', 'constant']) {
			const index = rows.findIndex((v) => v.kind === kind);
			const missing = { ...rows[index] };
			delete missing[field];
			assert.throws(() => build(rows.with(index, missing)), new RegExp(missing.name + ' lacks ' + field));
		}
	});
}
