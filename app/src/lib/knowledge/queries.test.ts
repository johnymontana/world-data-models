// The page's Cypher against the real engine, under Node: the shared graph from
// its committed bundle, and a library written with the importers' own rows.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, expect, test } from 'vitest';
import { GONE, LIBRARY_COUNTS, SHARED_SOURCE, libraryStatements, sharedEntries } from '../../../e2e/fixtures/library.mjs';
import { TYPES, entryTitle, type Claim, type Entry, type OpenQuestion } from '../../../../knowledge/core/index.mjs';
import { readAddress, writeAddress } from './address';
import { LINK_TYPES, cautions, facts, groups, provenance } from './present';
import { ENTRY_TYPES, KnowledgeQueries, searchWords, type EntryDetail, type Origin, type Reader } from './queries';

const entries = sharedEntries() as Entry[];
let reader: Reader;

beforeAll(() => {
	initSync({ module: readFileSync(createRequire(import.meta.url).resolve('@relate/relate-wasm/relate_bg.wasm')) });
	const stores: Record<string, RelateDb> = {
		knowledge: RelateDb.openBundle(readFileSync(new URL('../../../static/bundles/knowledge.rl', import.meta.url))),
		library: new RelateDb()
	};
	const run = (store: string, cypher: string, params: unknown) => {
		const envelope = JSON.parse(stores[store]!.execute(cypher, JSON.stringify(params)));
		if (envelope.error) throw new Error(envelope.error);
		return envelope;
	};
	for (const { cypher, params } of libraryStatements()) run('library', cypher, params);
	reader = { query: async (store, cypher, params = {}) => run(store, cypher, params) };
});

const shared = () => new KnowledgeQueries(reader, false);
const both = () => new KnowledgeQueries(reader, true);
const ids = (items: { id: string }[]) => items.map((i) => i.id).sort();
const open = async (id: string, store?: Origin): Promise<EntryDetail> => (await both().entry(id, store))!;
const group = (entry: EntryDetail, heading: string) => groups(entry).find((g) => g.heading === heading)?.links ?? [];

test('counts and lists hold every entry of every type, and the library adds its own', async () => {
	const [alone, together] = [await shared().counts(), await both().counts()];
	for (const [i, type] of ENTRY_TYPES.entries()) {
		const expected = entries.filter((e) => e.type === type);
		const added = (LIBRARY_COUNTS as Partial<Record<string, number>>)[type] ?? 0;
		expect(alone[i]).toEqual({ type, knowledge: expected.length, library: 0 });
		expect(together[i]).toEqual({ type, knowledge: expected.length, library: added });
		expect(ids(await shared().list(type))).toEqual(ids(expected));
		expect((await both().list(type)).filter((item) => item.origin === 'library')).toHaveLength(added);
	}
});

test('every entry opens with the links its file states, and each of them is found from the other end', async () => {
	const byId = new Map(entries.map((e) => [e.id, e]));
	const out: string[] = [];
	const back: string[] = [];
	for (const entry of entries) {
		const detail = (await shared().entry(entry.id))!;
		expect(detail.item.title).toBe(entryTitle(entry));
		for (const link of detail.links) (link.direction === 'out' ? out : back).push(link.direction === 'out' ? `${entry.id} ${link.rel} ${link.id}` : `${link.id} ${link.rel} ${entry.id}`);
	}
	const stated = entries.flatMap((entry) =>
		Object.entries(TYPES[entry.type].fields).flatMap(([field, spec]) => {
			const value = (entry as unknown as Record<string, unknown>)[field];
			if (!spec.rel || value === undefined) return [];
			const targets = (Array.isArray(value) ? value : [value]).map((v) => (typeof v === 'string' ? v : (v as { source: string }).source));
			for (const target of targets) expect(byId.has(target)).toBe(true);
			return targets.map((target) => `${entry.id} ${spec.rel} ${target}`);
		})
	);
	expect(out.sort()).toEqual(stated.sort());
	expect(back.sort()).toEqual(out);
}, 60_000);

test('every relationship of the format has a heading', () => {
	const rels = new Set(ENTRY_TYPES.flatMap((type) => Object.values(TYPES[type].fields).flatMap((f) => f.rel ?? [])));
	expect([...rels].filter((rel) => !LINK_TYPES.includes(rel))).toEqual([]);
});

test('search finds every word in any field, a DOI in any spelling, and respects the type', async () => {
	expect(searchWords('  CO₂  Budget budget ')).toEqual(['co2', 'budget']);
	expect(await shared().search('  ')).toEqual([]);
	const source = entries.find((e) => e.type === 'Source' && e.doi)! as { id: string; doi: string };
	expect(ids(await shared().search(`https://doi.org/${source.doi.toUpperCase()}`))).toEqual([source.id]);
	const budget = await shared().search('carbon budget 1-5', 'Claim');
	expect(ids(budget)).toEqual(['ar6-carbon-budget-1-5', 'gcb-2026-carbon-budget-1-5', 'igcc-2025-carbon-budget-1-5']);
	expect(budget[0]!.id).toBe('ar6-carbon-budget-1-5');
	expect((await shared().search('equilibrium climate sensitivity'))[0]!.title.toLowerCase()).toContain('equilibrium climate sensitivity');
	expect(await shared().search('invented')).toEqual([]);
	expect((await both().search('invented')).length).toBe(8);
});

test('an assessed value comes first and every other result is a claim of its own', async () => {
	const concept = await open('remaining-carbon-budget');
	const assessed = group(concept, 'Claims about it: assessed').map((l) => l.id);
	const others = group(concept, 'Claims about it: other results, oldest first');
	expect(assessed).toContain('ar6-carbon-budget-1-5');
	expect(others.map((l) => l.id)).toEqual(expect.arrayContaining(['gcb-2026-carbon-budget-1-5', 'igcc-2025-carbon-budget-1-5']));
	const dates = others.map((l) => String(l.item!.p.as_of));
	expect(dates).toEqual(dates.toSorted());
});

test('a question shows the claims about its concepts, those of the library too', async () => {
	const question = entries.find((e): e is OpenQuestion => e.type === 'OpenQuestion' && e.about.includes('equilibrium-climate-sensitivity'))!;
	const wanted = entries.filter((e): e is Claim => e.type === 'Claim' && e.about.some((id) => question.about.includes(id)));
	expect(ids((await shared().entry(question.id))!.related)).toEqual(ids(wanted));
	expect(ids((await open(question.id)).related)).toEqual(expect.arrayContaining(['fixture-sensitivity', 'fixture-update']));
});

test('a library entry links to the shared graph and is found from there; a missing one is named', async () => {
	const local = await open('fixture-sensitivity');
	expect(local.item.origin).toBe('library');
	expect(group(local, 'Contrasts with')).toMatchObject([{ id: 'ar6-ecs', item: { origin: 'knowledge' } }]);
	expect(group(local, 'Updated by')).toMatchObject([{ id: 'fixture-update', item: { origin: 'library' } }]);
	expect(cautions(local.item)).toEqual(['Superseded by a later claim']);
	expect(provenance(local.item).map((f) => f.field)).toEqual(['imported_at', 'model', 'check_result', 'user_confirmed']);
	expect(group(await open('ar6-ecs'), 'These results contrast with it').map((l) => l.id)).toContain('fixture-sensitivity');
	expect(group(await open('fixture-dangling'), 'About')).toEqual([{ rel: 'ABOUT', direction: 'out', id: GONE, item: null }]);

	// A claim on a source of the shared graph has no relationship to carry its place in it.
	const place = { locator: 'Results, p. 7', evidence: 'full-text' };
	const cites = await open('fixture-from-shared-source');
	expect(group(cites, 'Sources')).toMatchObject([{ id: SHARED_SOURCE, ...place, item: { origin: 'knowledge' } }]);
	const cited = group(await open(SHARED_SOURCE), 'Claims from this source').find((l) => l.id === 'fixture-from-shared-source')!;
	expect(cited).toMatchObject(place);
	expect(cited.item!.sources.map((s) => s.id)).toEqual([SHARED_SOURCE]);
});

test('without the library nothing of it is read', async () => {
	const queries = shared();
	expect(await queries.entry('fixture-sensitivity')).toBeNull();
	await queries.entry('ar6-ecs');
	expect(new Set(queries.asked.map((a) => a.store))).toEqual(new Set(['knowledge']));
});

test('a library claim that calls itself assessed does not stand with the assessed values', async () => {
	const concept = await open('equilibrium-climate-sensitivity');
	for (const link of concept.links) if (link.item?.origin === 'library') link.item.p.basis = 'assessed';
	expect(group(concept, 'Claims about it: assessed').every((l) => l.item!.origin === 'knowledge')).toBe(true);
	expect(group(concept, 'Claims about it: other results, oldest first').map((l) => l.id)).toContain('fixture-sensitivity');
});

test('only an https address becomes a link', async () => {
	const { item } = await open('fixture-paper');
	const { doi, ...p } = item.p;
	const address = (url: string) => facts({ ...item, p: { ...p, url } as typeof item.p }).find((f) => f.field === 'url')?.href;
	expect(address('javascript:alert(1)')).toBeUndefined();
	expect(address('https://example.org/a')).toBe('https://example.org/a');
});

test('an address reads back as it was written, and what is unknown is dropped', () => {
	for (const address of [{}, { id: 'ar6-ecs' }, { id: 'x1', store: 'library' }, { q: 'CO2 & ice', type: 'Claim', hideLibrary: true }] as const) {
		expect(readAddress(new URLSearchParams(writeAddress(address)))).toEqual(address);
	}
	expect(readAddress(new URLSearchParams('type=Nonsense&store=x&q=+&library=1'))).toEqual({});
});
