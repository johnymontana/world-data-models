// The library against the real engine in Node, with the browser around it faked
// (runtime/testing/rig.ts). What needs real private storage, several real tabs
// or a worker that really stops is in e2e/library.mjs.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatEntry, LIBRARY_LABEL, MAX_ENTRY_BYTES, TYPES, type Claim, type Concept, type Entry, type Item, type Provenance, type Source } from '../../../../knowledge/core/index.mjs';
import { createProvider, runIntake } from '../../../../intake/core/index.mjs';
import { durableStoreExists, type Constellation } from '../runtime';
import { storeOpener } from '../runtime/opener';
import { files, hold, onDisk, ORIGIN, requests, reset, tab, until, worker, workers } from '../runtime/testing/rig';
import { ImportRefused, Library } from './library';
import { loadReference } from './reference';

// The fixtures shared with knowledge/ and intake/ are plain JavaScript without types.
const fixtures = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), '..', path)).href);
const { failingCases, validGraph } = await fixtures('knowledge/test/cases.mjs');
const { articleHtml, DOI, fakeHost, modelClaim } = await fixtures('intake/test/cases.mjs');
const { anthropicStream, lists, openaiStream, stream } = await fixtures('intake/test/streams.mjs');

// The slowest takes 1.5 to 4.2 s at a load average of 17 to 33 on 4 cores, and 7 to 24 s at 27 to 55.
// Three runs on otherwise idle Linux (5 logical CPUs, 4-CPU quota), 586 to 691 ms at a one-minute load of 1.31 to 1.47.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
beforeEach(reset);

const shared = validGraph() as Entry[];
const TODAY = '2027-01-01';

const plain = <T>(entry: T): T => JSON.parse(JSON.stringify(entry));
const paper = (id: string, more: Partial<Source> = {}): Source => plain({
	format: 1, type: 'Source', id, kind: 'preprint', title: `Invented paper ${id}`, authors: ['A. Author'], year: 2024, doi: `10.1234/local-${id}`, peer_reviewed: 'no', licence: 'CC-BY-4.0', open_access: 'open', as_of: '2024-05-01', ...more
});
const claim = (id: string, source: string, more: Partial<Claim> = {}): Claim => plain({
	format: 1, type: 'Claim', id, statement: `Invented statement ${id}.`, basis: 'single-study', quantity: { value: 3, ranges: [{ low: 2.5, high: 4, meaning: 'likely range' }], unit: 'K' }, status: 'current', as_of: '2024', verification: 'to-verify',
	supported_by: [{ source, locator: { section: 'Abstract' }, evidence_basis: 'abstract', quote: 'an invented passage' }], about: ['sensitivity'], contrasts_with: ['assessed'], ...more
});
const concept = (id: string): Concept => ({ format: 1, type: 'Concept', id, name: `Concept ${id}` });
const provenance = (source_id: string, more: Partial<Provenance> = {}): Provenance => ({
	source_id, imported_at: '2026-12-31T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'a'.repeat(64), check_result: 'passed', user_confirmed: false, ...more
});

/** One tab: a coordinator, its library, and a small `knowledge` store. */
function setup({ retired = [] as Item[], reference = shared } = {}) {
	const c: Constellation = tab();
	const openStore = storeOpener(c);
	const library = new Library({
		runtime: c,
		exists: () => durableStoreExists('library'),
		open: (create) => openStore({ name: 'library', kind: 'opfs', worker: 'workspace', create: create ? 'now' : 'never' }),
		openKnowledge: async () => {
			if (c.has('knowledge')) return;
			await c.addStore({ name: 'knowledge', kind: 'memory', worker: 'reference' });
			await c.execute('knowledge', 'CREATE (:Claim {key: "assessed", statement: "Statement of assessed."})');
		},
		reference: async () => ({ entries: reference, retired }),
		today: () => TODAY
	});
	const rows = async (cypher: string) => (await c.query('library', cypher)).rows;
	return { c, library, rows, openStore };
}

/** Everything in the store, in an order of its own. */
const dump = async (rows: (cypher: string) => Promise<unknown[]>) =>
	JSON.stringify([await rows('MATCH (n) RETURN labels(n) AS l, properties(n) AS p ORDER BY n.key'), await rows('MATCH (a)-[r]->(b) RETURN a.key AS a, type(r) AS t, b.key AS b, properties(r) AS p ORDER BY a, t, b')]);
const links = async (rows: (cypher: string) => Promise<Record<string, unknown>[]>) => (await rows('MATCH (a)-[r]->(b) RETURN a.key + " " + type(r) + " " + b.key AS l ORDER BY l')).map((row) => row.l);
const refusal = (promise: Promise<unknown>) => promise.then(() => { throw new Error('was accepted'); }, (err: unknown) => { expect(err).toBeInstanceOf(ImportRefused); return (err as ImportRefused).problems; });

const first = (): Entry[] => [paper('mine'), claim('mine-claim', 'mine', { about: ['mine-term', 'sensitivity'] }), concept('mine-term')];
const second = (): Entry[] => [paper('next'), claim('next-claim', 'next', { about: ['mine-term'], updates: ['mine-claim'] })];

describe('importing', () => {
	it.each([
		{ value: 1e19 }, { value: 2 ** 63 }, { value: -(2 ** 63) }, { value: 1e20 },
		{ ranges: [{ low: 0, high: 1e19, meaning: 'likely range' }] },
		{ ranges: [{ low: -1e19, high: 0, meaning: 'likely range' }] }
	])('refuses an out-of-range whole number before creating the store (%j)', async (number) => {
		const { library } = setup();
		const entry = claim('mine-claim', 'mine', { quantity: { ...number, unit: 'J' } });
		const problems = await refusal(library.import([paper('mine'), entry], provenance('mine')));
		const field = 'value' in number ? 'value' : number.ranges[0]!.low < 0 ? 'ranges[0].low' : 'ranges[0].high';
		expect(problems).toMatchObject([{ rule: 'integer-range', id: entry.id, field: `quantity.${field}`, message: expect.stringMatching(/another unit/) }]);
		expect(await library.list()).toEqual({ imports: [], exists: false, available: true, reason: '' });
		expect(onDisk()).toEqual([]);
	});

	it.each([9e18, 1e21])('exports a supported large quantity byte for byte (%j)', async (value) => {
		const { library } = setup();
		const entries = [paper('mine'), claim('mine-claim', 'mine', { quantity: { value, unit: 'J' } })];
		await library.import(entries, provenance('mine'));
		expect((await library.entries()).map((entry) => formatEntry(entry))).toEqual(entries.map((entry) => formatEntry(entry)));
	});

	it('creates the store on the first import, with label and provenance on every node', async () => {
		const { library, rows } = setup();
		expect(await library.list()).toEqual({ imports: [], exists: false, available: true, reason: '' });
		expect([await library.entries(), await library.sharedLinks(), onDisk(), workers.length]).toEqual([[], [], [], 0]);

		const report = await library.import(first(), provenance('mine'), { each: { 'mine-claim': { user_confirmed: true, check_result: 'failed' } } });
		expect(report).toEqual({ source_id: 'mine', written: ['mine', 'mine-claim', 'mine-term'], removed: [], replaced: false });
		const nodes = (await rows('MATCH (n) RETURN properties(n) AS p ORDER BY n.key')).map((row) => row.p as Record<string, unknown>);
		expect(nodes).toHaveLength(3);
		for (const node of nodes) {
			expect(node).toMatchObject({ origin: 'local-import', source_id: 'mine', imported_at: '2026-12-31T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', evidence_basis: 'abstract', text_sha256: 'a'.repeat(64) });
			expect(node.label).toMatch(new RegExp(`^${LIBRARY_LABEL}`));
			expect([typeof node.check_result, typeof node.user_confirmed, typeof node.entry_json]).toEqual(['string', 'boolean', 'string']);
		}
		expect(nodes[1]).toMatchObject({ key: 'mine-claim', ref_about: ['sensitivity'], ref_contrasts_with: ['assessed'], check_result: 'failed', user_confirmed: true, value: 3, low: 2.5 });
		expect(await links(rows)).toEqual(['mine-claim ABOUT mine-term', 'mine-claim SUPPORTED_BY mine']);
		expect(await library.list()).toEqual({
			imports: [{ source_id: 'mine', title: 'Invented paper mine', imported_at: '2026-12-31T10:00:00.000Z', provider: 'openai', model: 'a-model', tool_version: '0.1.0', text_sha256: 'a'.repeat(64), entries: 3, claims: 1, confirmed: 1, failed_check: 1 }],
			exists: true, available: true, reason: ''
		});
	});

	it('gives entries back byte for byte', async () => {
		const { library } = setup();
		await library.import(first(), provenance('mine'));
		await library.import(second(), provenance('next'));
		const given = [...first(), ...second()].map(formatEntry).sort();
		expect((await library.entries()).map(formatEntry).sort()).toEqual(given);
		expect((await library.entries('next')).map((entry) => entry.id)).toEqual(['next', 'next-claim']);
	});

	it('takes claims from a work that is in the shared graph already', async () => {
		const { library } = setup();
		await library.import([claim('from-shared', 'paper')], provenance('paper'));
		expect((await library.list()).imports).toMatchObject([{ source_id: 'paper', title: null, entries: 1 }]);
	});

	it('does not replace entries added or edited after the preview, even with identical ids', async () => {
		const { library } = setup();
		const empty = await library.snapshot();
		await library.import(first(), provenance('mine'), { preview: empty });
		const preview = await library.snapshot();
		expect(preview.map((row) => row.source_id)).toEqual(['mine', 'mine', 'mine']);
		expect(await refusal(library.import(first(), provenance('mine'), { preview: empty }))).toMatchObject([{ rule: 'changed' }]);
		const changed = first().map((e) => e.type === 'Source' ? { ...e, title: 'Updated title' } : e);
		await library.import(changed, provenance('mine'), { preview });
		expect(await refusal(library.import(first(), provenance('mine'), { preview }))).toMatchObject([{ rule: 'changed' }]);
		expect(await library.entries()).toEqual(changed);
	});

	it('replaces the entries of a paper imported again, and keeps what other imports link to', async () => {
		const { library, rows } = setup();
		await library.import([...first(), concept('dropped')], provenance('mine'));
		await library.import(second(), provenance('next'));
		expect((await rows('MATCH (c:Claim {key: "mine-claim"}) RETURN c.status AS s'))[0]!.s).toBe('superseded');
		const again = [paper('mine', { title: 'A better title' }), claim('mine-claim', 'mine', { about: ['mine-term'], quantity: undefined, contrasts_with: undefined }), concept('mine-term')];
		const report = await library.import(again, provenance('mine', { model: 'another-model' }));
		expect(report).toMatchObject({ removed: ['dropped'], replaced: true });
		expect(await links(rows)).toEqual(['mine-claim ABOUT mine-term', 'mine-claim SUPPORTED_BY mine', 'next-claim ABOUT mine-term', 'next-claim SUPPORTED_BY next', 'next-claim UPDATES mine-claim']);
		// Properties that did not come back are gone, and the update from the other import still counts.
		expect((await rows('MATCH (c:Claim {key: "mine-claim"}) RETURN c.value AS value, c.ref_contrasts_with AS ref, c.status AS status, c.model AS model'))[0]).toEqual({ value: null, ref: null, status: 'superseded', model: 'another-model' });
		expect((await rows('MATCH (n) RETURN count(n) AS n'))[0]!.n).toBe(5);
	});

	it('writes an entry that comes back as another type once, unless another import links to it', async () => {
		const { library, rows } = setup();
		const term = { format: 1, type: 'Variable', id: 'mine-term', name: 'Term' } as Entry;
		const changed = [...first().slice(0, 2), term];
		await library.import(first(), provenance('mine'));
		await library.import(changed, provenance('mine'));
		expect(await rows('MATCH (n {key: "mine-term"}) RETURN labels(n) AS l')).toEqual([{ l: ['Variable'] }]);
		await library.import(second(), provenance('next'));
		const before = await dump(rows);
		expect(await refusal(library.import(first(), provenance('mine')))).toMatchObject([{ rule: 'link', id: 'next-claim' }]);
		expect(await dump(rows)).toBe(before);
	});

	it('creates the library also while a component is looking for it', async () => {
		const { library, openStore } = setup();
		const look = { name: 'library', kind: 'opfs', worker: 'workspace', create: 'never' } as const;
		const looking = openStore(look);
		const importing = library.import(first(), provenance('mine'));
		// The import waits behind a look of its own making and one that started later.
		const later = looking.then(() => openStore(look));
		expect((await looking).status).toBe('absent');
		expect((await importing).written).toHaveLength(3);
		await later;
		expect((await openStore(look)).status).toBe('ready');
		expect(await library.entries()).toHaveLength(3);
	});

	it('runs imports that were started together one after the other', async () => {
		const { library } = setup();
		const [a, b, c] = await Promise.allSettled([library.import(first(), provenance('mine')), library.import(second(), provenance('next')), library.import([paper('other', { doi: '10.1234/local-mine' })], provenance('other'))]);
		expect([a.status, b.status, c.status]).toEqual(['fulfilled', 'fulfilled', 'rejected']);
		expect(await library.entries()).toHaveLength(5);
	});
});

describe('refusing', () => {
	it.each<[string, string, () => Entry[], Partial<Provenance>]>([
		['an id of the shared graph', 'id-unique', () => [paper('paper')], { source_id: 'paper' }],
		['a DOI of the shared graph', 'doi-duplicate', () => [paper('mine', { doi: '10.1234/paper' })], {}],
		['a DOI of the library', 'doi-duplicate', () => [paper('mine', { doi: '10.1234/local-there' })], {}],
		['an id of the library', 'id-unique', () => [paper('mine'), concept('there-term')], {}],
		['a retired id', 'id-retired', () => [paper('mine'), concept('gone')], {}],
		['a date in the future', 'future', () => [paper('mine', { as_of: '2027-02-01' })], {}],
		['a claim that cites another source', 'import-source', () => [paper('mine'), claim('mine-claim', 'report-a')], {}],
		['a claim that updates an assessed one', 'assessed-protected', () => [paper('mine'), claim('mine-claim', 'mine', { updates: ['assessed'], contrasts_with: undefined })], {}],
		['incomplete provenance', 'provenance', () => [paper('mine')], { text_sha256: 'x' }],
		['nothing', 'empty', () => [], {}]
	])('%s is refused, before and after there is a library', async (_, rule, entries, more) => {
		const { library, rows } = setup({ retired: [{ entry: { id: 'gone', retired: '2026-01-01', reason: 'For a test.' } }] });
		if (!/library/.test(_)) {
			expect((await refusal(library.import(entries(), provenance('mine', more)))).map((p) => p.rule)).toContain(rule);
			expect([onDisk(), workers.length]).toEqual([[], 0]);
		}
		await library.import([paper('there'), concept('there-term')], provenance('there'));
		const before = await dump(rows);
		expect((await refusal(library.import(entries(), provenance('mine', more)))).map((p) => p.rule)).toContain(rule);
		expect(await dump(rows)).toBe(before);
	});

	it('failing examples of the format are refused under their rule, and write nothing', async () => {
		type Case = { rule: string; name: string; entries?: (graph: Entry[]) => Entry[] };
		// Left out: what needs an assessment report in the shared graph (tried above), and a rule that needs a repository.
		const elsewhere = ['assessed-basis', 'assessed-protected', 'dataset-manifest'];
		const cases = (failingCases as Case[]).filter((c) => c.entries && !elsewhere.includes(c.rule));
		expect(new Set(cases.map((c) => c.rule)).size).toBeGreaterThan(10);
		expect(cases.filter((c) => c.rule === 'schema').length).toBeGreaterThan(15);
		// The valid graph as one import: every claim is from the paper that was read.
		const graph = () =>
			(validGraph() as Entry[]).map((entry): Entry => (entry.type === 'Claim' ? { ...entry, basis: 'single-study', supported_by: entry.supported_by.map((support) => ({ ...support, source: 'paper' })) } : entry));
		const { library } = setup({ reference: [] });
		for (const { rule, name, entries } of cases) {
			expect((await refusal(library.import(entries!(graph()), provenance('paper')))).map((p) => p.rule), name).toContain(rule);
			expect(onDisk(), name).toEqual([]);
		}
		// Without the change it is accepted, so the change is why each was refused.
		expect((await library.import(graph(), provenance('paper'))).written).toHaveLength(graph().length);
	});

	it('a paper whose dropped entry another import links to is refused', async () => {
		const { library, rows } = setup();
		await library.import(first(), provenance('mine'));
		await library.import(second(), provenance('next'));
		const before = await dump(rows);
		expect(await refusal(library.import([paper('mine')], provenance('mine')))).toMatchObject([{ rule: 'link', id: 'next-claim' }, { rule: 'link', id: 'next-claim' }]);
		expect(await dump(rows)).toBe(before);
	});

	// What the shared graph gains after an import is found in the list `setup` was given.
	it('a paper whose dropped entry the shared graph has by now is refused while another import links to it', async () => {
		const reference = [...shared];
		const { library, rows } = setup({ reference });
		await library.import(first(), provenance('mine'));
		await library.import(second(), provenance('next'));
		const before = await dump(rows);
		reference.push(concept('mine-term'));
		expect((await refusal(library.import(first(), provenance('mine')))).map((p) => p.rule)).toContain('id-unique');
		const without = first().slice(0, 2);
		const problems = await refusal(library.import(without, provenance('mine')));
		expect(problems).toMatchObject([{ rule: 'link', id: 'next-claim', field: 'about' }]);
		expect(problems[0]!.message).toMatch(/mine-term.*shared graph has it now/);
		expect(await dump(rows)).toBe(before);
		// What the message says to do works, and both then link to the shared entry.
		await library.remove('next');
		expect((await library.import(without, provenance('mine'))).removed).toEqual(['mine-term']);
		await library.import(second(), provenance('next'));
		expect((await library.sharedLinks()).filter((link) => link.id === 'mine-term').map((link) => link.from)).toEqual(['mine-claim', 'next-claim']);
	});

	it('refuses an entry too long to be read back, and keeps the library readable', async () => {
		const { library } = setup();
		// Within every limit of the schema, for an entry of just the longest text and one of a character more.
		const authors = Array.from({ length: 2900 }, () => 'A'.repeat(50));
		let room = MAX_ENTRY_BYTES - formatEntry(paper('mine', { authors })).length;
		for (let i = 0; room > 0; i += 1) {
			const more = Math.min(room, 149);
			authors[i] += 'A'.repeat(more);
			room -= more;
		}
		const longest = paper('mine', { authors });
		expect(formatEntry(longest)).toHaveLength(MAX_ENTRY_BYTES);
		const tooLong = paper('mine', { authors: authors.with(-1, `${authors.at(-1)}A`) });
		expect(await refusal(library.import([tooLong], provenance('mine')))).toMatchObject([{ rule: 'size', id: 'mine' }]);
		expect(onDisk()).toEqual([]);
		await library.import([longest], provenance('mine'));
		expect(await library.entries()).toEqual([longest]);
	});
});

describe('removing', () => {
	it('removes one import, and a claim it had superseded stands again', async () => {
		const { library, rows } = setup();
		await library.import(first(), provenance('mine'));
		const before = await dump(rows);
		await library.import(second(), provenance('next'));
		expect(await refusal(library.remove('mine'))).toMatchObject([{ rule: 'link', id: 'next-claim' }, { rule: 'link', id: 'next-claim' }]);
		expect(await library.entries()).toHaveLength(5);
		expect(await library.remove('next')).toEqual(['next', 'next-claim']);
		expect(await dump(rows)).toBe(before);
		expect(await library.remove('next')).toEqual([]);
	});

	it('deletes the library with its files, and can start again', async () => {
		const { library } = setup();
		await library.delete();
		await library.import(first(), provenance('mine'));
		await library.delete();
		expect([onDisk(), await library.exists(), await library.list()]).toEqual([[], false, { imports: [], exists: false, available: true, reason: '' }]);
		await library.import(first(), provenance('mine'));
		expect(await library.entries()).toHaveLength(3);
	});
});

describe('tabs and failures', () => {
	it('says that another tab owns the library, and refuses to write there', async () => {
		const [one, other] = [setup(), setup()];
		await one.library.import(first(), provenance('mine'));
		const reason = 'Your library belongs to another tab. Open in another tab. Close it there, or take it over here.';
		expect(await other.library.list()).toEqual({ imports: [], exists: true, available: false, reason });
		for (const attempt of [() => other.library.import(second(), provenance('next')), () => other.library.remove('mine'), () => other.library.delete(), () => other.library.entries()]) await expect(attempt()).rejects.toThrow(reason);
		expect(await one.library.entries()).toHaveLength(3);
		other.library.takeOver();
		await until(() => other.c.snapshot().stores.some((s) => s.name === 'library' && s.status === 'ready'));
		await other.library.import(second(), provenance('next'));
		expect(await other.library.entries()).toHaveLength(5);
	});

	it('either writes an import or says why not when another tab takes the library meanwhile', async () => {
		const [one, other] = [setup(), setup()];
		await one.library.import(first(), provenance('mine'));
		await other.library.list();
		const reading = hold((request) => request.op === 'query' && request.args.cypher.includes('entry_json'));
		const late = one.library.import([paper('late', { doi: '10.1234/local-next' })], provenance('late'));
		await reading.reached;
		other.library.takeOver();
		reading.release();
		const outcome = await late.then(() => 'written', (err: Error) => err.message);
		await until(() => other.c.snapshot().stores.some((s) => s.name === 'library' && s.status === 'ready'));
		expect((await other.library.entries()).some((entry) => entry.id === 'late')).toBe(outcome === 'written');
		if (outcome !== 'written') expect(outcome).toMatch(/owned-elsewhere|another tab/);
	});

	it('keeps the old import if the worker is lost before the new one is written', async () => {
		const { c, library, rows } = setup();
		await library.import(first(), provenance('mine'));
		const before = await dump(rows);
		const writing = hold((request) => request.op === 'write');
		const lost = library.import([paper('mine')], provenance('mine')).then(() => 'written', (err: Error) => err.message);
		await writing.reached;
		worker('workspace').crash();
		writing.release();
		expect(await lost).toMatch(/boom/);
		await until(() => c.snapshot().stores.some((s) => s.name === 'library' && s.status === 'ready'));
		expect(await dump(rows)).toBe(before);
	});

	it('tries again after the engine could not be loaded', async () => {
		const { library } = setup();
		const engine = files.get(`${ORIGIN}/engine.wasm`)!;
		files.set(`${ORIGIN}/engine.wasm`, () => new Response('', { status: 503 }));
		await expect(library.import(first(), provenance('mine'))).rejects.toThrow('not ready (failed)');
		files.set(`${ORIGIN}/engine.wasm`, engine);
		await library.import(first(), provenance('mine'));
		expect(await library.entries()).toHaveLength(3);
	});
});

it('reads links to the shared graph in library and looks them up in knowledge', async () => {
	const { library } = setup();
	await library.import(first(), provenance('mine'));
	expect(await library.sharedLinks()).toEqual([
		{ from: 'mine-claim', relationship: 'ABOUT', id: 'sensitivity', node: null },
		{ from: 'mine-claim', relationship: 'CONTRASTS_WITH', id: 'assessed', node: { type: 'Claim', properties: { key: 'assessed', statement: 'Statement of assessed.' } } }
	]);
	expect(await library.sharedLinks(['mine'])).toEqual([]);
});

it.each([['anthropic', anthropicStream], ['openai', openaiStream]] as const)('keeps the key of %s out of every property of every node and relationship', async (name, write) => {
	const KEY = 'sk-marker-0123456789-never-stored';
	const answers = [JSON.stringify({ claims: [modelClaim()], outputs: [], follow_up: [] }), JSON.stringify({ verdicts: [{ claim: 1, difference: null, verdict: 'yes' }] })];
	const sent: string[] = [];
	const provider = createProvider({
		provider: name, key: KEY, browser: true,
		fetch: async (url, init) => {
			sent.push(JSON.stringify(init?.headers ?? {}));
			return /\/models(\?|$)/.test(url) ? Response.json(lists[name]) : stream(write(answers.shift()));
		}
	});
	const host = fakeHost({ pages: { 'https://journal.example.net/new-study': articleHtml() } });
	const result = await runIntake(DOI, { known: shared, host, provider, local: { library: [] } });
	expect(result.status).toBe('entries');
	// The whole import: a model's answers, with the key in the provider; and the key handed over by mistake.
	expect(sent.some((headers) => headers.includes(KEY))).toBe(true);
	const { c, library, rows } = setup();
	const careless = { ...result.provenance!, key: KEY, apiKey: KEY } as Provenance;
	await library.import(result.entries!, careless, { each: Object.fromEntries(result.entries!.map((entry) => [entry.id, { key: KEY } as object])) });
	const everything = await dump(rows);
	expect(JSON.parse(everything)[0].length).toBe(result.entries!.length);
	expect(everything).not.toContain(KEY);
	expect(JSON.stringify(c.snapshot())).not.toContain(KEY);
});

describe('the reference entries', () => {
	const built = (file: string) => readFileSync(`static/knowledge-entries/${file}`, 'utf8');
	const url = `${ORIGIN}/knowledge-entries/manifest.json`;

	it('are every entry of the pack the app ships, without quotations', async () => {
		files.set(url, built('manifest.json'));
		files.set(`${ORIGIN}/knowledge-entries/entries.json`, built('entries.json'));
		const { entries, retired } = await loadReference(url);
		const pack = JSON.parse(readFileSync('static/packs/knowledge/manifest.json', 'utf8')) as { nodes: number; sha256: string; licence: string };
		const manifest = JSON.parse(built('manifest.json'));
		expect([entries.length, manifest.pack_sha256, manifest.licence]).toEqual([pack.nodes, pack.sha256, pack.licence]);
		expect(typeof manifest.attribution).toBe('string');
		expect(retired).toHaveLength(manifest.retired);
		expect(built('entries.json')).not.toContain('"quote"');
	});

	it('are refused if a byte has changed', async () => {
		const text = built('entries.json');
		const at = text.indexOf('"value":') + 8;
		const changed = text.slice(0, at) + (text[at] === '9' ? '8' : '9') + text.slice(at + 1);
		expect(createHash('sha256').update(changed).digest('hex')).not.toBe(JSON.parse(built('manifest.json')).files[0].sha256);
		files.set(url, built('manifest.json'));
		files.set(`${ORIGIN}/knowledge-entries/entries.json`, changed);
		await expect(loadReference(url)).rejects.toThrow('does not match the checksum');
		expect(requests).toHaveLength(3);
	});
});

it('lists the library as absent when asked during its deletion', async () => {
	const { library } = setup();
	await library.import(first(), provenance('mine'));
	const closing = hold((request) => request.op === 'close' && request.args.store === 'library');
	const deleting = library.delete();
	await closing.reached;
	// The files still exist, but the coordinator would queue a query behind the deletion.
	const listing = library.list();
	closing.release();
	await deleting;
	expect(await listing).toEqual({ imports: [], exists: false, available: true, reason: '' });
});

it.each([['the first import', false], ['deletion and re-creation', true]] as const)('enforces unique keys for every label after %s', async (_, recreate) => {
	const { c, library } = setup();
	await library.import(first(), provenance('mine'));
	if (recreate) {
		await library.delete();
		await library.import(first(), provenance('mine'));
	}
	// Bypass the importer's own duplicate-id check and exercise the engine constraints.
	for (const label of Object.keys(TYPES)) {
		const duplicate = `CREATE (:${label} {key: "same"}), (:${label} {key: "same"})`;
		await expect(c.execute('library', duplicate), label).rejects.toThrow(/constraint|unique/i);
	}
});

it('lets another tab make its first import during a look for the library', async () => {
	const [one, other] = [setup(), setup()];
	const root = navigator.storage.getDirectory.bind(navigator.storage);
	let release!: () => void;
	let reached!: () => void;
	const wait = new Promise<void>((resolve) => (release = resolve));
	const looking = new Promise<void>((resolve) => (reached = resolve));
	// Only hold the look. The importing tab must be able to check the same disk.
	const directory = vi.spyOn(navigator.storage, 'getDirectory').mockImplementationOnce(async () => {
		reached();
		await wait;
		return root();
	});
	const look = one.openStore({ name: 'library', kind: 'opfs', worker: 'workspace', create: 'never' });
	try {
		await looking;
		expect((await other.library.import(first(), provenance('mine'))).written).toHaveLength(3);
	} finally {
		release();
		directory.mockRestore();
	}
	expect((await look).status).toBe('owned-elsewhere');
	expect(await other.library.entries()).toHaveLength(3);
});

it('imports while giving up the name of a library deleted by another tab', async () => {
	const [one, other] = [setup(), setup()];
	await one.library.import(first(), provenance('mine'));
	expect((await other.library.list()).available).toBe(false);
	// The waiting tab gets its turn, finds no files and starts to release the name.
	// Start the import from that notification, before the fake lock is released.
	const importing = new Promise<Awaited<ReturnType<Library['import']>>>((resolve) => {
		const stop = other.c.subscribe(({ stores }) => {
			if (!stores.some((s) => s.name === 'library' && s.status === 'absent')) return;
			stop();
			resolve(other.library.import([paper('new')], provenance('new')));
		});
	});
	const [report] = await Promise.all([importing, one.library.delete()]);
	expect(report.written).toEqual(['new']);
	expect(await other.library.entries()).toEqual([paper('new')]);
});
