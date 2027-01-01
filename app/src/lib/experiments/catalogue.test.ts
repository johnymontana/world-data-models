import { expect, test } from 'vitest';
import { componentSlugs, experimentAt, experiments } from './catalogue';
import { gatherClaims } from './evidence';

test('every experiment in the knowledge graph has a component here, and every component an entry', () => {
	expect(experiments.length).toBeGreaterThan(0);
	expect(experiments.map((e) => e.slug).sort()).toEqual(componentSlugs().sort());
	// The address is the question's id wherever an experiment is the question's own.
	for (const { slug, entry } of experiments) expect([entry.id, experimentAt(slug)]).toEqual([`experiment-${slug}`, entry]);
	expect(experimentAt('nothing')).toBeUndefined();
});

test('a claim with two sources is one claim', () => {
	const row = { claim: 'a', statement: 'A.', quantity: null, context: null, basis: 'Assessed', status: 'current', verification: 'checked', as_of: '2021', source_title: 'T', source_kind: 'Paper', source_year: 2021, source_url: null, locator: null };
	const claims = gatherClaims([{ ...row, source: 'one' }, { ...row, source: 'two' }, { ...row, claim: 'b', source: 'one' }]);
	expect([...claims.values()].map((c) => [c.id, c.sources.map((s) => s.id)])).toEqual([['a', ['one', 'two']], ['b', ['one']]]);
});
