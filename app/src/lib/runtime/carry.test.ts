// Which strings make the carrier ask the engine for their types, and at what cost.
// What it does with the answers is tested against the real engine in constellation.test.ts.

import { describe, expect, it } from 'vitest';
import { carriedRows } from './carry';

/** Carry one string past an engine that calls everything a STRING; returns how many queries that took. */
function queriesFor(x: string): number {
	let queries = 0;
	const execute = () => {
		queries += 1;
		const rows = [queries === 1 ? { x } : { t0: ['STRING'] }];
		return { json: JSON.stringify({ rows }), columns: ['x'], rows };
	};
	expect(carriedRows('MATCH (v) RETURN v.x AS x', execute, (reason) => new Error(reason))).toEqual([JSON.stringify({ x })]);
	return queries;
}

describe('text that could be another type’s', () => {
	it.each(['NaN', 'Infinity', '-Infinity', '2020-01-01', 'PT1S', '2020-01-01T00:00:00[Europe/London]', '7', 'a1'])('asks about %j', (text) => {
		expect(queriesFor(text)).toBe(2);
	});

	it.each(['', 'plain', 'NaN ', '-NaN', 'Infinity\n', '2020 01', ' 7', '7\n', 'two words 7'])('does not ask about %j', (text) => {
		expect(queriesFor(text)).toBe(1);
	});

	it('looks at a long value once, not once per digit', () => {
		// The check used to backtrack, and took many seconds for each. The bound is generous for a busy machine.
		const coordinates = Array.from({ length: 6000 }, (_, i) => `[${i}.25,${i}.5]`).join(',');
		for (const long of [`${'1'.repeat(100_000)} x`, `{"coordinates":[${coordinates}],"name":"New York"}`]) {
			const start = performance.now();
			expect(queriesFor(long)).toBe(1);
			expect(performance.now() - start).toBeLessThan(2000);
		}
	});
});
