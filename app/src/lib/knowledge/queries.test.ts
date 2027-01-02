// The page's Cypher against the real engine, under Node: the shared graph from
// its committed bundle, and a library written with the importers' own rows.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, expect, test, vi } from 'vitest';
import { GONE, LIBRARY_COUNTS, SHARED_SOURCE, libraryStatements, sharedEntries } from '../../../e2e/fixtures/visitor-library.mjs';
import { CONFIDENCE_TERMS, TYPES, entryTitle, type Claim, type Entry, type Experiment, type OpenQuestion } from '../../../../knowledge/core/index.mjs';
import { readAddress, writeAddress } from './address';
import { LINK_TYPES, cautions, experimentSlug, facts, groups, provenance, summary } from './present';
import { ENTRY_TYPES, KnowledgeQueries, isAssessed, searchWords, type EntryDetail, type Origin, type Reader } from './queries';

const entries = sharedEntries() as Entry[];
let reader: Reader;

// The slowest but one takes 9 to 20 s at a load average of 17 to 33 on 4 cores, and 7 to 51 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 0.78 to 1.89 s at a one-minute load of 1.24 to 1.57.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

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
});

test('every relationship of the format has a heading', () => {
	const rels = new Set(ENTRY_TYPES.flatMap((type) => Object.values(TYPES[type].fields).flatMap((f) => f.rel ?? [])));
	expect([...rels].filter((rel) => !LINK_TYPES.includes(rel))).toEqual([]);
});

test('search finds every word, a DOI in any spelling, and respects the type', async () => {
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

// A test for each type, because each searches once for every entry of it.
test.each(ENTRY_TYPES)('search finds every %s by what a list shows of it', async (type) => {
	const lost: string[] = [];
	for (const item of await both().list(type)) {
		const shown = [item.title, ...summary(item).map((part) => part.replace(/^as of /, '').replaceAll(' · ', ' '))];
		if (!(await both().search(shown.join(' '), type)).some((hit) => hit.id === item.id)) lost.push(item.id);
	}
	expect(lost).toEqual([]);
	// For the claims, the most of any type: 11 to 19 s at a load average of 17 to 33, and 37 to 125 s at 27 to 55.
	// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 2.19 to 3.02 s at a one-minute load of 1.24 to 1.57.
}, 400_000);

test('search finds an entry by the labels a list shows', async () => {
	const labelled = (label: string) => entries.filter((e) => e.type === 'Source' && e.kind === label);
	expect(ids(await shared().search('preprint', 'Source'))).toEqual(expect.arrayContaining(ids(labelled('preprint'))));
	const single = entries.filter((e) => e.type === 'Claim' && e.basis === 'single-study');
	expect(ids(await shared().search('single study', 'Claim'))).toEqual(expect.arrayContaining(ids(single)));
	expect(ids(await shared().search('ppm', 'Variable'))).toContain('concentrations');
	expect(ids(await shared().search('gfdl 2018', 'Source')).length).toBeGreaterThan(0);
	// The usual state of a claim is not a word of it.
	expect((await shared().search('current', 'Claim')).length).toBeLessThan(5);
});

test('search takes compatibility characters for what they stand for, in the entry as in the words', async () => {
	const found = async (words: string) => ids(await both().search(words, 'Claim')).includes('fixture-from-shared-source');
	for (const words of ['CO₂', 'CO2', 'co2 UPTAKE', 'W m⁻²', 'W m-2', 'W m\u22122', 'm⁻² uptake']) expect(await found(words), words).toBe(true);
	expect(await found('CO3')).toBe(false);
});

test('search puts assessed values before every other claim', async () => {
	for (const words of ['energy imbalance', 'observed warming', 'human-caused warming', 'carbon budget']) {
		const standing = (await both().search(words, 'Claim')).map(isAssessed);
		expect(new Set(standing), words).toEqual(new Set([true, false]));
		expect(standing, words).toEqual(standing.toSorted((a, b) => Number(b) - Number(a)));
	}
});

test('a claim says what is recorded of its confidence, and never that there is no term when its own words have one', async () => {
	const said = async (id: string) => facts((await open(id)).item).find((f) => f.field === 'confidence')!.text;
	for (const claim of entries.filter((e): e is Claim => e.type === 'Claim')) {
		const text = await said(claim.id);
		const ranges = (claim.quantity?.ranges ?? []).map((r) => [r.meaning, ...(r.confidence ?? [])].join(' '));
		const has = (words: string) => CONFIDENCE_TERMS.some((term) => words.toLowerCase().includes(term));
		if (claim.confidence) expect(text, claim.id).toBe(claim.confidence.join(', '));
		else {
			expect(text.includes('statement'), claim.id).toBe(has(claim.statement));
			expect(text.includes('range'), claim.id).toBe(ranges.some(has));
			expect(text === 'No term recorded in this entry', claim.id).toBe(![claim.statement, ...ranges].some(has));
		}
	}
	expect(await said('ar6-amoc-decline')).toBe('No separate term recorded: see the wording of the statement');
	expect(await said('ar6-tcre')).toBe('No separate term recorded: see the wording of the range');
});

test('a claim says whether its sources were peer reviewed', async () => {
	const words = { yes: 'Yes', no: 'No', unknown: 'Unknown' };
	const sources = new Map(entries.flatMap((e) => (e.type === 'Source' ? [[e.id, e] as const] : [])));
	const said = (item: EntryDetail['item']) => facts(item).find((f) => f.field === 'peer_reviewed')?.text;
	for (const claim of entries.filter((e): e is Claim => e.type === 'Claim')) {
		const of = claim.supported_by.map((s) => sources.get(s.source)!);
		const text = said((await open(claim.id)).item)!;
		if (new Set(of.map((s) => s.peer_reviewed)).size === 1) expect(text, claim.id).toBe(words[of[0]!.peer_reviewed]);
		else for (const s of of) expect(text, claim.id).toContain(`${words[s.peer_reviewed]}: ${s.title}`);
	}
	expect(said((await open('fixture-sensitivity')).item)).toBe('No');
	const { item } = await open('fixture-from-shared-source');
	expect(said(item)).toBe(words[sources.get(SHARED_SOURCE)!.peer_reviewed]);
	// The source is no longer in the shared graph, or one of two is not.
	expect(said({ ...item, sources: [] })).toBe('Unknown');
	const reviewed = item.sources.map((source) => ({ ...source, p: { ...source.p, peer_reviewed: 'yes' } }));
	expect(said({ ...item, sources: reviewed, p: { ...item.p, ref_supported_by: [SHARED_SOURCE, GONE] } })).toBe(`Yes: ${reviewed[0]!.title}; Unknown: ${GONE}`);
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
	expect(provenance(local.item).map((f) => f.field)).toEqual(['imported_at', 'model', 'check_result', 'check_model', 'user_confirmed']);
	expect(provenance(local.item).find((f) => f.field === 'check_model')!.text).toBe('fixture-checker (anthropic)');
	// One provider did both steps.
	expect(provenance((await open('fixture-update')).item).map((f) => f.field)).toEqual(['imported_at', 'model', 'check_result', 'user_confirmed']);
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

test('an experiment says what it leaves out, leads to its page and is found from its question, its claims and what it uses', async () => {
	const experiments = entries.filter((e): e is Experiment => e.type === 'Experiment');
	expect(experiments.length).toBeGreaterThan(0);
	for (const experiment of experiments) {
		const detail = await open(experiment.id);
		expect(`experiment-${experimentSlug(detail.item)}`).toBe(experiment.id);
		const left = facts(detail.item).find((f) => f.field === 'leaves_out')!.text;
		for (const sentence of experiment.leaves_out) expect(left).toContain(sentence);
		expect(ids(group(detail, 'Claims it shows'))).toEqual([...experiment.shows].sort());
		expect(ids(group(detail, 'Uses'))).toEqual([...experiment.uses_models, ...(experiment.uses_scenarios ?? []), ...(experiment.uses_datasets ?? [])].sort());
		expect(ids(group(await open(experiment.addresses), 'Experiments on this question'))).toContain(experiment.id);
		expect(ids(group(await open(experiment.shows[0]!), 'Experiments that show it'))).toContain(experiment.id);
		expect(ids(group(await open(experiment.uses_models[0]!), 'Experiments that use it'))).toContain(experiment.id);
		for (const words of [experiment.name, experiment.summary, experiment.leaves_out.at(-1)!]) expect(ids(await shared().search(words, 'Experiment')), words).toContain(experiment.id);
	}
	// Only the project's own have a page, and nothing else does.
	const { item } = await open(experiments[0]!.id);
	expect(experimentSlug({ ...item, origin: 'library' })).toBeUndefined();
	expect(experimentSlug((await open(experiments[0]!.addresses)).item)).toBeUndefined();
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
