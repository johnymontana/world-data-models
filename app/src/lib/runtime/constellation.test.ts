// The coordinator against the real engine, with the browser around it faked:
// see testing/rig.ts. Each test names the audit finding it guards.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Constellation } from './constellation';
import type { StoreSpec } from './types';
import { files, hold, ORIGIN, requests, reset, soon, status, tab, until, worker, workers } from './testing/rig';
import { addPack } from './testing/packs';

// The engine is slow to start on a busy machine; no test depends on being quick.
vi.setConfig({ testTimeout: 30_000 });
beforeEach(reset);

const memory = (name: string, id = name): StoreSpec => ({ name, kind: 'memory', worker: id });
const durable = (name: string, id = name): StoreSpec => ({ name, kind: 'opfs', worker: id });
const rows = async (c: Constellation, store: string, cypher: string) => (await c.query(store, cypher, undefined, { bigint: true })).rows;
const count = async (c: Constellation, store: string) => (await rows(c, store, 'MATCH (n) RETURN count(n) AS n'))[0]!.n;
const message = (promise: Promise<unknown>) => promise.then(() => 'resolved', (err: Error) => err.message);

const COPY = { from: 'a', read: 'MATCH (v:V) RETURN properties(v) AS p ORDER BY v.key', to: 'b', write: 'UNWIND $rows AS row CREATE (v:V) SET v = row.p' };

async function two(): Promise<Constellation> {
	const c = tab();
	await c.addStore(memory('a'));
	await c.addStore(memory('b'));
	return c;
}

describe('values that cross between stores', () => {
	const NUMBERS = 'CREATE (:V {key: "v", whole: 1.0, big: 9007199254740993, tiny: 5e-324, zero: -0.0, third: 1.0/3, list: [1.0, 2.5], n: 3, when: "2020-01-01", text: "NaN", yes: true})';
	const READ =
		'MATCH (v:V) RETURN v.whole / 2 AS half, toString(v.big) AS big, v.third = 1.0/3 AS third, toString(v.zero) AS zero, [k IN ["whole", "big", "tiny", "zero", "third", "list", "n", "when", "text", "yes"] | valueType(v[k])] AS types, v.when AS when, v.text AS text, v.tiny AS tiny';

	it.each(['fork', 'transfer'])('keeps numbers and types in %s (json-roundtrip-changes-types)', async (how) => {
		const c = await two();
		await c.execute('a', NUMBERS);
		if (how === 'fork') await c.fork('a', 'copy');
		else await c.transfer(COPY);
		const copied = await rows(c, how === 'fork' ? 'copy' : 'b', READ);
		expect(copied).toEqual(await rows(c, 'a', READ));
		expect(copied[0]).toMatchObject({ half: 0.5, big: '9007199254740993' });
	});

	it.each([
		['0.0/0.0', /NaN or infinite/],
		['-1.0/0.0', /NaN or infinite/],
		['[1.0, 1.0/0.0]', /NaN or infinite/],
		['date("2020-01-01")', /DATE/],
		['datetime("2020-01-01T00:00:00Z")', /DATETIME/],
		['localtime("10:00")', /TIME/],
		['duration("P1Y2M")', /DURATION/],
		['duration({days: -3})', /DURATION/],
		['[date("2020-01-01")]', /DATE/],
		['point({x: 1, y: 2})', /POINT/],
		['vector([1.0, 2.0], 2, FLOAT32)', /VECTOR/]
	])('refuses %s in fork and transfer, naming the property', async (value, reason) => {
		const c = await two();
		await c.execute('a', `CREATE (:V {key: "a", x: "2020-01-01"}), (:V {key: "v", x: ${value}})`);
		for (const outcome of [await message(c.transfer(COPY)), await message(c.fork('a', 'copy'))]) {
			expect(outcome).toMatch(reason);
			expect(outcome).toContain('p.x');
		}
		expect(await count(c, 'b')).toBe(0);
	});

	it('looks inside nodes, nested lists and oddly named columns', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v", `it\'s`: date("2020-01-01"), s: "2020-01-01"})');
		const write = 'UNWIND $rows AS row CREATE (:V {key: row.key})';
		const read = (r: string) => message(c.transfer({ ...COPY, write, read: `MATCH (v:V) RETURN v.key AS key, ${r}` }));
		expect(await read('v')).toMatch(/it's.*DATE/s);
		expect(await read('[{a: [v{.*}]}] AS `o``dd`')).toMatch(/it's.*DATE/s);
		expect(await read('[{a: [v.s]}] AS `o``dd`')).toBe('resolved');
		expect(await read('v.s AS srid, v.s AS crs;')).toBe('resolved');
	});

	it('refuses a NaN or infinite parameter instead of deleting the property (nonfinite-params-become-null)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {v: 3.5})');
		for (const v of [NaN, Infinity, -Infinity]) {
			await expect(c.execute('a', 'MATCH (n:V) SET n.v = $v', { v })).rejects.toMatchObject({ kind: 'engine', message: expect.stringContaining('"v"') });
		}
		expect(await rows(c, 'a', 'MATCH (n:V) RETURN n.v AS v')).toEqual([{ v: 3.5 }]);
	});

	it('returns 64-bit integers from execute on request (console-rounds-integers)', async () => {
		const c = await two();
		const big = 9007199254740993n;
		const { rows } = await c.execute('a', 'CREATE (n:V {id: $big}) RETURN n.id AS id', { big }, { bigint: true });
		expect(rows).toEqual([{ id: big }]);
	});
});

describe('fork', () => {
	it('copies the relationships of a node with several labels once (fork-duplicates-multilabel-rels)', async () => {
		const c = await two();
		await c.execute(
			'a',
			'CREATE (p:Place:City {key: "p"}), (q:City {key: "q"}), (r:City:Port:Place {key: "r"}) CREATE (p)-[:ROAD {km: 1.0}]->(q), (q)-[:ROAD]->(r), (r)-[:ROAD]->(p), (p)-[:ROAD]->(q), (p)-[:ROAD]->(p)'
		);
		const edges = 'MATCH (x)-[r:ROAD]->(y) RETURN x.key AS x, y.key AS y, r.km AS km, labels(x) AS l ORDER BY x, y, km';
		const fork = await c.fork('a', 'copy');
		expect([fork.nodes, fork.relationships]).toEqual([3, 5]);
		expect(await rows(c, 'copy', edges)).toEqual(await rows(c, 'a', edges));
	});

	it('fails when a relationship cannot be copied because a node has no key', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v"})-[:R]->(:V)');
		await expect(c.fork('a', 'copy')).rejects.toThrow(/2 nodes and 0 relationships instead of 2 and 1/);
	});

	it('copies one state of the source, whatever is written meanwhile (reads-across-pages-not-a-snapshot)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v"}), (:W {key: "w"})');
		// Stop after the first label's nodes were read, before the rest.
		const gate = hold((r, w) => w.id === 'scenarios' && r.op === 'write' && r.args.statements[0]!.cypher.startsWith('UNWIND'));
		const fork = c.fork('a', 'copy');
		await gate.reached;
		const write = c.execute('a', 'CREATE (:V {key: "late"})-[:R]->(:W {key: "late"})');
		await new Promise((resolve) => setTimeout(resolve, 50));
		gate.release();
		const copy = await soon(fork);
		await write;
		expect([copy.nodes, copy.relationships]).toEqual([2, 0]);
		expect(await count(c, 'a')).toBe(4);
	});
});

describe('transfer', () => {
	const PAGED = { ...COPY, read: 'MATCH (v:V) RETURN properties(v) AS p ORDER BY v.key SKIP $skip LIMIT $limit', pageSize: 2 };

	it('reads all its pages from one state of the source (reads-across-pages-not-a-snapshot)', async () => {
		const c = await two();
		await c.execute('a', 'UNWIND range(1, 6) AS i CREATE (:V {key: i})');
		const gate = hold((r, w) => w.id === 'b' && r.op === 'write');
		const transfer = c.transfer(PAGED);
		await gate.reached;
		const remove = c.execute('a', 'MATCH (v:V) WHERE v.key <= 2 DELETE v');
		await new Promise((resolve) => setTimeout(resolve, 50));
		gate.release();
		expect((await soon(transfer)).rows).toBe(6);
		await remove;
		expect(await rows(c, 'b', 'MATCH (v:V) RETURN collect(v.key) AS keys')).toEqual([{ keys: [1, 2, 3, 4, 5, 6] }]);
	});

	it('writes nothing if the target’s worker is replaced on the way (transfer-not-atomic-across-restart)', async () => {
		const c = tab();
		await c.addStore(memory('a'));
		await c.addStore(durable('b'));
		await c.execute('a', 'UNWIND range(1, 6) AS i CREATE (:V {key: i})');
		const gate = hold((r, w) => w.id === 'a' && (r.op === 'query' || r.op === 'export'));
		const transfer = message(c.transfer({ ...COPY, chunkSize: 2 }));
		await gate.reached;
		// Long enough for a reopened store to be ready, if nothing stands in the way.
		const restart = c.restartWorker('b');
		await new Promise((resolve) => setTimeout(resolve, 300));
		gate.release();
		expect(await soon(transfer)).not.toBe('resolved');
		await soon(restart);
		expect(status(c, 'b')).toBe('ready');
		expect(await count(c, 'b')).toBe(0);
	});

	it('does not deadlock with a transfer the other way (mutual-transfer-deadlock)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "a"})');
		await c.execute('b', 'CREATE (:V {key: "b"})');
		await soon(Promise.all([c.transfer(COPY), c.transfer({ ...COPY, from: 'b', to: 'a' })]));
		expect(await soon(count(c, 'a'))).toBe(3);
		expect(await soon(count(c, 'b'))).toBe(2);
	});

	it('resolves once the rows are in, even if they cannot be counted (transfer-rejects-after-commit)', async () => {
		const c = tab();
		await c.addStore(memory('a'));
		await c.addStore(durable('b'));
		await c.execute('a', 'CREATE (:V {key: "v"})');
		const gate = hold((r, w) => w.id === 'b' && r.op === 'stats');
		const transfer = c.transfer(COPY);
		await gate.reached;
		worker('b').crash();
		gate.release();
		expect((await soon(transfer)).rows).toBe(1);
		await until(() => status(c, 'b') === 'ready');
		expect(await count(c, 'b')).toBe(1);
	});

	it('refuses sizes that would never finish (chunksize-zero-infinite-loop)', async () => {
		const c = await two();
		for (const size of [0, -1, 1.5, NaN]) {
			await expect(c.transfer({ ...COPY, pageSize: size })).rejects.toThrow(/positive integer/);
			await expect(c.transfer({ ...COPY, chunkSize: size })).rejects.toThrow(/positive integer/);
		}
	});
});

describe('calls', () => {
	it('survives a parameter that cannot be sent (uncloneable-param-poisons-link)', async () => {
		const c = tab({ callTimeoutMs: 1500 });
		await c.addStore(memory('a'));
		const refused = await c.query('a', 'RETURN $f AS f', { f: () => 1 }).catch((err: unknown) => err);
		await c.query('a', 'RETURN 1 AS n');
		await new Promise((resolve) => setTimeout(resolve, 2000));
		expect(c.snapshot().workers[0]).toMatchObject({ status: 'ready', restarts: 0 });
		expect(refused).toMatchObject({ kind: 'engine', message: expect.stringContaining('cannot be sent') });
	});

	it('gives a query longer than the watchdog its time (query-timeout-above-watchdog-kills-worker)', async () => {
		const c = tab({ callTimeoutMs: 1500, statementTimeoutMs: 1000 });
		await c.addStore(memory('a'));
		const gate = hold((r) => r.op === 'query');
		const slow = c.query('a', 'RETURN 1 AS n', undefined, { timeoutMs: 10_000 });
		await gate.reached;
		await new Promise((resolve) => setTimeout(resolve, 2000));
		gate.release();
		expect((await slow).rows).toEqual([{ n: 1 }]);
		expect(() => tab({ callTimeoutMs: 1000, statementTimeoutMs: 1000 })).toThrow(RangeError);
	});

	it('keeps reference data read-only whatever the options say (query-options-can-override-readonly)', async () => {
		addPack('ref');
		const c = tab();
		await c.addStore({ name: 'ref', kind: 'bundle-readonly', worker: 'ref', source: { type: 'pack', url: '/packs/ref/manifest.json' } });
		const options = { readOnly: false, store: 'ref' } as { bigint?: boolean };
		await expect(c.query('ref', 'CREATE (:X)', undefined, options)).rejects.toThrow(/read access mode/);
		expect(await count(c, 'ref')).toBe(3);
	});
});

describe('restarts', () => {
	it('joins a restart already under way (concurrent-restart-orphans-worker)', async () => {
		const c = tab();
		await c.addStore(durable('a'));
		await c.execute('a', 'CREATE (:V)');
		await soon(Promise.all([c.restartWorker('a'), c.restartWorker('a')]));
		expect(status(c, 'a')).toBe('ready');
		expect(await count(c, 'a')).toBe(1);
		expect(workers.filter((w) => !w.terminated)).toHaveLength(1);
	});

	it('leaves no worker behind when the replacement dies too, and can still be restarted', async () => {
		const c = tab();
		await c.addStore(durable('a'));
		const gate = hold((r) => r.op === 'open');
		const restart = message(c.restartWorker('a'));
		await gate.reached;
		worker('a').crash();
		gate.release();
		expect(await soon(restart)).toMatch(/could not be restarted/);
		expect(workers.every((w) => w.terminated)).toBe(true);
		await c.restartWorker('a');
		expect(status(c, 'a')).toBe('ready');
	});

	it('does not count requested restarts as crashes, and says when one fails (deliberate-restarts-hit-crash-limit)', async () => {
		const c = tab();
		await c.addStore(durable('a'));
		for (let i = 0; i < 5; i += 1) await c.restartWorker('a');
		expect(status(c, 'a')).toBe('ready');
		const state = () => c.snapshot().workers[0]!;
		// Crashes are still limited to three a minute.
		for (let i = 0; i < 4; i += 1) {
			const before = state().restarts;
			worker('a').crash();
			await until(() => state().restarts > before && state().status !== 'restarting');
		}
		expect(state().status).toBe('failed');
		await c.restartWorker('a');
		expect(status(c, 'a')).toBe('ready');
	});

	it('downloads the engine again after a failure (engine-fetch-failure-cached-forever)', async () => {
		const c = tab();
		const engine = files.get(`${ORIGIN}/engine.wasm`)!;
		files.set(`${ORIGIN}/engine.wasm`, () => Promise.reject(new TypeError('Failed to fetch')));
		expect((await c.addStore(memory('a', 'w'))).status).toBe('failed');
		await expect(c.restartWorker('w')).rejects.toThrow(/Failed to fetch/);
		files.set(`${ORIGIN}/engine.wasm`, engine);
		expect((await c.addStore(memory('b', 'w'))).status).toBe('ready');
		await c.restartWorker('w');
		expect(status(c, 'a')).toBe('ready');
		expect(workers.filter((w) => !w.terminated)).toHaveLength(1);
	});

	it('reports a store with no source as lost, not as seeded again (memory-store-falsely-seeded-again)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V)');
		await c.restartWorker('a');
		expect(status(c, 'a')).toBe('lost');
	});
});

describe('packs', () => {
	const source = (name: string) => ({ type: 'pack', url: `/packs/${name}/manifest.json` }) as const;
	const open = (c: Constellation, name: string, id = name) => c.addStore({ name, kind: 'bundle-readonly', worker: id, source: source(name) });

	it('seeds a durable store again if its first seeding did not finish (partial-seed-accepted-on-reopen)', async () => {
		addPack('half', { breakPart: 'rels.A.R.B.jsonl' });
		const first = tab();
		const store: StoreSpec = { ...durable('half'), source: source('half') };
		expect((await first.addStore(store)).status).toBe('failed');
		first.dispose();
		addPack('half');
		const second = tab();
		await second.addStore(store);
		await until(() => status(second, 'half') === 'ready');
		expect(second.snapshot().stores[0]).toMatchObject({ nodes: 3, relationships: 1 });
	});

	it.each([
		['a missing endpoint', { rel: { a: 'nobody', b: 'b', p: {} } }, /created 0, expected 1/],
		['a repeated key', { nodes: [{ key: 'a' }, { key: 'a' }] }, /created 1, expected 2/],
		['wrong totals', { manifest: { nodes: 4 } }, /the manifest says 4/],
		['a wrong identity', { manifest: { sha256: 'f'.repeat(64) } }, /sha256/]
	])('refuses a pack with %s (pack-totals-and-identity-unchecked)', async (_what, change, reason) => {
		addPack('bad', change);
		const info = await open(tab(), 'bad');
		expect(info.status).toBe('failed');
		expect(info.detail).toMatch(reason);
	});

	it('finds endpoints by the key the pack declares', async () => {
		addPack('keyed', { key: 'code' });
		expect(await open(tab(), 'keyed')).toMatchObject({ status: 'ready', nodes: 3, relationships: 1 });
	});

	it.each(['https://elsewhere.test/x.jsonl', '//elsewhere.test/x.jsonl', '../other/x.jsonl', '%2e%2e/x.jsonl', '/x.jsonl'])(
		'does not follow a manifest to %s (manifest-may-name-other-origin)',
		async (file) => {
			addPack('far', { rename: file });
			requests.length = 0;
			expect((await open(tab(), 'far')).detail).toMatch(/outside the pack/);
			expect(requests.filter((r) => r.endsWith('x.jsonl'))).toEqual([]);
		}
	);

	it('opens no bundle without a checksum (bundle-opens-without-checksum)', async () => {
		files.set(`${ORIGIN}/x.rl`, new Uint8Array(8));
		const info = await tab().addStore({ name: 'x', kind: 'bundle-readonly', worker: 'x', source: { type: 'bundle', url: '/x.rl' } });
		expect(info).toMatchObject({ status: 'failed', detail: expect.stringMatching(/no sha256/) });
		expect(requests).not.toContain(`${ORIGIN}/x.rl`);
	});

	it('does not hold up other stores in the worker for a stalled download, and gives up on it (stalled-pack-blocks-page)', async () => {
		addPack('good');
		addPack('slow');
		files.set(`${ORIGIN}/packs/slow/nodes.A.jsonl`, () => new Promise<Response>(() => {}));
		const c = tab({ fetchTimeoutMs: 4000 });
		const slow = open(c, 'slow', 'shared');
		await until(() => requests.some((r) => r.endsWith('slow/nodes.A.jsonl')));
		expect((await soon(open(c, 'good', 'shared'), 3000)).status).toBe('ready');
		expect(await soon(count(c, 'good'))).toBe(3);
		expect(status(c, 'slow')).toBe('seeding');
		expect(await soon(slow)).toMatchObject({ status: 'failed', detail: expect.stringMatching(/did not arrive/) });
		expect(c.snapshot().workers[0]!.restarts).toBe(0);
	});

	it('passes on the manifest’s placeholder mark, to forks too (placeholder-not-labelled-in-ui)', async () => {
		addPack('sample', { manifest: { placeholder: true } });
		addPack('real');
		const c = tab();
		expect((await open(c, 'sample')).placeholder).toBe(true);
		expect((await open(c, 'real')).placeholder).toBe(false);
		expect((await c.fork('sample', 'copy')).placeholder).toBe(true);
		const kept: StoreSpec = { ...durable('kept'), source: source('sample') };
		await c.addStore(kept);
		await c.restartWorker('kept');
		expect(c.snapshot().stores.find((s) => s.name === 'kept')).toMatchObject({ detail: 'Recovered: reopened from disk.', placeholder: true });
	});
});

describe('stores that come and go', () => {
	it('never repeats a version stamp (version-stamp-reused)', async () => {
		const c = tab();
		const seen = new Set<string>();
		for (let i = 0; i < 3; i += 1) {
			await c.addStore(memory('a'));
			await c.execute('a', `CREATE (:V {i: ${i}})`);
			seen.add(c.version('a'));
			await c.removeStore('a');
		}
		expect(seen.size).toBe(3);
	});

	it('frees the name of a store that failed after it was opened (failed-store-handle-leaks)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v", p: point({x: 1, y: 2})})');
		await expect(c.fork('a', 'copy')).rejects.toThrow();
		await c.removeStore('copy');
		await c.execute('a', 'MATCH (v:V) REMOVE v.p');
		expect((await c.fork('a', 'copy')).nodes).toBe(1);
	});

	it('can add a durable store again at once (readd-reports-another-tab)', async () => {
		const c = tab();
		await c.addStore(durable('a'));
		await c.execute('a', 'CREATE (:V)');
		await c.removeStore('a');
		expect(await c.addStore(durable('a'))).toMatchObject({ status: 'ready', nodes: 1 });
	});
});

describe('tabs', () => {
	it('gives up a store it is still opening, and only then lets the other tab have it (handover-while-opening-breaks-ownership)', async () => {
		const engine = files.get(`${ORIGIN}/engine.wasm`) as () => Response;
		// One download per tab, each finished when the test says so.
		const arrive: (() => void)[] = [];
		files.set(`${ORIGIN}/engine.wasm`, () => new Promise<void>((resolve) => arrive.push(resolve)).then(engine));
		const [one, other] = [tab(), tab()];
		const first = one.addStore(durable('w'));
		await until(() => arrive.length === 1);
		expect((await other.addStore(durable('w'))).status).toBe('owned-elsewhere');
		other.takeOver('w');
		// The other tab gets the store without waiting for the first one's download.
		await until(() => arrive.length === 2);
		arrive[0]!();
		await soon(first);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect([status(one, 'w'), status(other, 'w')]).toEqual(['owned-elsewhere', 'opening']);
		arrive[1]!();
		await until(() => status(other, 'w') === 'ready');
		expect(status(one, 'w')).toBe('owned-elsewhere');
		await expect(one.execute('w', 'CREATE (:V)')).rejects.toThrow(/owned-elsewhere/);
		await other.execute('w', 'CREATE (:V)');
	});

	it('closes a handle whose opening had begun before handing over', async () => {
		const [one, other] = [tab(), tab()];
		const gate = hold((r) => r.op === 'open');
		const first = one.addStore(durable('w'));
		await gate.reached;
		await other.addStore(durable('w'));
		other.takeOver('w');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(status(other, 'w')).toBe('owned-elsewhere');
		gate.release();
		await soon(first);
		await until(() => status(other, 'w') === 'ready');
		expect(status(one, 'w')).toBe('owned-elsewhere');
	});

	it('can take a store back after it was asked for twice (double-takeover-queues-twice)', async () => {
		const [one, other] = [tab(), tab()];
		await one.addStore(durable('w'));
		await other.addStore(durable('w'));
		const owner = () => [one, other].map((t) => status(t, 'w') === 'ready');
		other.takeOver('w');
		other.takeOver('w');
		await until(() => owner()[1]!);
		one.takeOver('w');
		await until(() => owner()[0]!);
		other.takeOver('w');
		await until(() => !owner()[0]);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(owner()).toEqual([false, true]);
	});

	it('hands a store to the tab that asked, not the one that waited longest (takeover-three-tabs-wrong-tab)', async () => {
		const all = [tab(), tab(), tab()];
		for (const t of all) await t.addStore(durable('w'));
		const owners = () => all.map((t) => status(t, 'w') === 'ready');
		for (const next of [2, 1, 0, 2, 0, 1]) {
			all[next]!.takeOver('w');
			await until(() => owners()[next]!);
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(owners()).toEqual(all.map((_, i) => i === next));
		}
	});

	it('gives the store to one of two tabs that ask at the same time', async () => {
		const all = [tab(), tab(), tab()];
		for (const t of all) await t.addStore(durable('w'));
		all[1]!.takeOver('w');
		all[2]!.takeOver('w');
		await new Promise((resolve) => setTimeout(resolve, 300));
		const states = all.map((t) => status(t, 'w'));
		expect(states[0]).toBe('owned-elsewhere');
		expect(states.filter((s) => s === 'ready')).toHaveLength(1);
	});
});
