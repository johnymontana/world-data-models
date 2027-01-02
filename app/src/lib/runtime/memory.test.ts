// Real coordinator and store hosts. Each worker has its own simulated high
// water mark so replacement does not depend on the allocator or on timing.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Constellation } from './constellation';
import { estimateStoreBytes } from './memory';
import { addPack } from './testing/packs';
import { hold, reset, status, tab, until, worker, workers } from './testing/rig';

vi.setConfig({ testTimeout: 90_000 });
beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

const budget = 64 * 1024 * 1024;
it('estimates the initial memory plus both kinds of elements and a quarter of headroom', () => {
	expect(estimateStoreBytes(0, 0)).toBe(22.5 * 1024 * 1024);
	expect(estimateStoreBytes(10000, 20000)).toBe(22.5 * 1024 * 1024 + 30000 * 1536);
	for (const n of [-1, 0.5, NaN, Infinity]) expect(() => estimateStoreBytes(n, 1)).toThrow(RangeError);
});
const info = (c: Constellation, id: string) => c.snapshot().workers.find((w) => w.id === id)!;
const warnings = (c: Constellation) => c.snapshot().log.filter((entry) => entry.level === 'warn');
const durable = (name: string) => ({ name, worker: 'workspace', kind: 'opfs' } as const);
const pack = (name: string) => {
	addPack(name);
	return { name, worker: 'reference', kind: 'bundle-readonly', source: { type: 'pack', url: `/packs/${name}/manifest.json` } } as const;
};

it('takes the smaller explicit budget, replaces both reference handles once and answers twenty reads during replacement', async () => {
	const c = tab();
	await c.addStore({ ...pack('atlas'), memoryBudgetBytes: 2 * budget });
	await c.addStore({ ...pack('knowledge'), memoryBudgetBytes: budget });
	expect(info(c, 'reference')).toMatchObject({ memoryBudgetBytes: budget, lastMemoryReplacement: null });
	const first = worker('reference');
	const gate = hold((request) => request.op === 'boot');
	first.minimumWasmBytes = budget + 1;
	const trigger = await c.query('knowledge', 'MATCH (n) RETURN count(n) AS count');
	expect(trigger.rows).toEqual([{ count: 3 }]);
	await gate.reached;
	const reads = Array.from({ length: 20 }, (_, i) =>
		c.query(i % 2 ? 'atlas' : 'knowledge', 'MATCH (a:A)-[:R]->(b:B) RETURN a.key AS a, b.key AS b, $i AS i', { i })
	);
	const results = Promise.allSettled(reads);
	gate.release();
	expect(await results).toEqual(reads.map((_, i) => ({
		status: 'fulfilled', value: expect.objectContaining({ rows: [{ a: 'a', b: 'b', i }] })
	})));
	expect(first.terminated).toBe(true);
	expect(workers).toHaveLength(2);
	expect(info(c, 'reference')).toMatchObject({ status: 'ready', restarts: 1, lastMemoryReplacement: expect.any(Number) });
	expect(info(c, 'reference').wasmBytes).toBeLessThan(budget);
});

it('finishes a transfer, closes both durable handles and reopens them before admitting queued work', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(durable('workspace'));
	await c.addStore(durable('library'));
	await c.addStore(pack('source'));
	const sample = 'MATCH (a:Run)-[r:OUTPUT]->(b:Result) RETURN a.key AS id, r.name AS name, b.value AS value';
	await c.execute('workspace', 'CREATE (:Run {key: "sample"})-[:OUTPUT {name: "test"}]->(:Result {value: -1.25})');
	const before = await c.stats('workspace');
	const rows = (await c.query('workspace', sample)).rows;
	expect(before).toEqual({ nodes: 2, relationships: 1 });
	expect(rows).toEqual([{ id: 'sample', name: 'test', value: -1.25 }]);
	const version = c.version('workspace');
	const first = worker('workspace');
	const gate = hold((request) => request.op === 'close');
	// The first reply over budget is the transaction's begin. Replacement must
	// wait for the whole transfer, including both writes and the commit.
	first.minimumWasmBytes = budget + 1;
	const report = await c.transfer({
		from: 'source', read: 'MATCH (n:A) RETURN n.key AS key', to: 'library',
		write: 'UNWIND $rows AS row CREATE (:Entry {key: row.key})', chunkSize: 1
	});
	expect(report).toMatchObject({ rows: 2, chunks: 2 });
	await gate.reached;
	const reads = Promise.all([c.stats('workspace'), c.query('workspace', sample), c.query('library', 'MATCH (e:Entry) RETURN e.key AS key ORDER BY key')]);
	gate.release();
	const [after, outputs, entries] = await reads;
	expect(after).toEqual(before);
	expect(outputs.rows).toEqual(rows);
	expect(entries.rows).toEqual([{ key: 'a' }, { key: 'a2' }]);
	expect(first.served.slice(-2)).toEqual(['close', 'close']);
	expect(first.terminated).toBe(true);
	expect(c.version('workspace')).not.toBe(version);
	expect(info(c, 'workspace')).toMatchObject({ status: 'ready', restarts: 1 });
});

it('opens a newly registered store on the replacement even if it arrived during the first close', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(durable('workspace'));
	const first = worker('workspace');
	const closing = hold((request) => request.op === 'close');
	first.minimumWasmBytes = budget + 1;
	await c.stats('workspace');
	await closing.reached;
	const opening = c.addStore(durable('library'));
	// Let the new store get its lock and take its place before the old worker goes.
	await new Promise<void>((resolve) => setImmediate(resolve));
	closing.release();
	expect((await opening).status).toBe('ready');
	expect(first.served.filter((op) => op === 'open')).toHaveLength(1);
	expect(worker('workspace').served.filter((op) => op === 'open')).toHaveLength(2);
	await c.execute('library', 'CREATE (:Entry)');
	expect(await c.stats('library')).toEqual({ nodes: 1, relationships: 0 });
});

it('finishes writes queued during replacement before handing the store to a second tab', async () => {
	const one = tab({ memoryBudgetBytes: budget });
	const other = tab();
	await one.addStore(durable('workspace'));
	expect((await other.addStore(durable('workspace'))).status).toBe('owned-elsewhere');
	const booting = hold((request) => request.op === 'boot');
	worker('workspace').minimumWasmBytes = budget + 1;
	await one.stats('workspace');
	await booting.reached;
	const saved = one.execute('workspace', 'CREATE (:Entry {key: "queued"})');
	other.takeOver('workspace');
	// Deliver the request while the replacement still has no open handles.
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(status(other, 'workspace')).toBe('owned-elsewhere');
	booting.release();
	expect((await saved).bookmark).toBeTruthy();
	await until(() => status(other, 'workspace') === 'ready');
	expect(status(one, 'workspace')).toBe('owned-elsewhere');
	expect((await other.query('workspace', 'MATCH (e:Entry) RETURN e.key AS key')).rows).toEqual([{ key: 'queued' }]);
});

it.each(['removeStore', 'deleteStore'] as const)('finishes queued reads before %s during replacement', async (close) => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(durable('workspace'));
	await c.execute('workspace', 'CREATE (:Entry {key: "first"})');
	const closing = hold((request) => request.op === 'close');
	worker('workspace').minimumWasmBytes = budget + 1;
	await c.stats('workspace');
	await closing.reached;
	const queued = c.query('workspace', 'MATCH (e:Entry) RETURN e.key AS key');
	const closed = c[close]('workspace');
	closing.release();
	const [result] = await Promise.all([queued, closed]);
	expect(result.rows).toEqual([{ key: 'first' }]);
	expect(c.has('workspace')).toBe(false);
	expect(await c.addStore(durable('workspace'))).toMatchObject({ status: 'ready', nodes: close === 'removeStore' ? 1 : 0 });
});

it.each(['fork', 'seeded', 'empty'])('warns and preserves edits when a worker holds a writable %s memory store', async (kind) => {
	const c = tab({ memoryBudgetBytes: budget, scenarioWorkers: ['reference'] });
	await c.addStore(pack('knowledge'));
	if (kind === 'fork') await c.fork('knowledge', 'draft');
	else if (kind === 'seeded') await c.addStore({ ...pack('draft'), kind: 'memory' });
	else await c.addStore({ name: 'draft', kind: 'memory', worker: 'reference' });
	await c.execute('draft', 'CREATE (:Edit {key: "keep"})');
	worker('reference').minimumWasmBytes = budget + 1;
	await c.stats('knowledge');
	expect((await c.query('draft', 'MATCH (e:Edit) RETURN e.key AS key')).rows).toEqual([{ key: 'keep' }]);
	expect(warnings(c)).toHaveLength(1);
	expect(info(c, 'reference')).toMatchObject({ restarts: 0, lastMemoryReplacement: null });
	expect(workers).toHaveLength(1);
});

it('replaces an over-budget worker only after the last fork leaves', async () => {
	const c = tab({ memoryBudgetBytes: budget, scenarioWorkers: ['reference'] });
	await c.addStore(pack('knowledge'));
	await c.fork('knowledge', 'first');
	await c.fork('knowledge', 'second');
	worker('reference').minimumWasmBytes = budget + 1;
	await c.stats('knowledge');
	await c.removeStore('first');
	expect(await c.stats('second')).toEqual({ nodes: 3, relationships: 1 });
	expect(info(c, 'reference').restarts).toBe(0);
	await c.removeStore('second');
	expect(await c.stats('knowledge')).toEqual({ nodes: 3, relationships: 1 });
	expect(info(c, 'reference').restarts).toBe(1);
	expect(warnings(c)).toHaveLength(1);
});

it.each([true, false])('preserves an intentionally emptied durable pack without seeding again (close failure %s)', async (fail) => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore({ ...durable('workspace'), source: pack('initial').source });
	expect(await c.stats('workspace')).toEqual({ nodes: 3, relationships: 1 });
	await c.execute('workspace', 'MATCH (n) DETACH DELETE n');
	await c.addStore(durable('library'));
	const first = worker('workspace');
	const post = first.postMessage.bind(first);
	if (fail) vi.spyOn(first, 'postMessage').mockImplementation((request) => {
		if (request.op === 'close' && request.args.store === 'library') throw new Error('simulated refusal');
		post(request);
	});
	first.minimumWasmBytes = budget + 1;
	await c.stats('workspace');
	expect(await c.stats('workspace')).toEqual({ nodes: 0, relationships: 0 });
	expect(info(c, 'workspace').restarts).toBe(fail ? 0 : 1);
	expect(workers.flatMap((w) => w.served).filter((op) => op === 'seed')).toHaveLength(1);
});

it('restores previously closed handles if a later clean close fails', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(durable('workspace'));
	await c.addStore(durable('library'));
	await c.execute('workspace', 'CREATE (:Entry {key: "before"})');
	const host = worker('workspace');
	const post = host.postMessage.bind(host);
	vi.spyOn(host, 'postMessage').mockImplementation((request) => {
		if (request.op === 'close' && request.args.store === 'library') throw new Error('simulated refusal');
		post(request);
	});
	host.minimumWasmBytes = budget + 1;
	await c.stats('workspace');
	expect((await c.query('workspace', 'MATCH (n) RETURN n.key AS key')).rows).toEqual([{ key: 'before' }]);
	expect(c.snapshot().stores.find((s) => s.name === 'library')!.status).toBe('failed');
	expect(host.terminated).toBe(false);
	expect(info(c, 'workspace').restarts).toBe(0);
});

it('warns without replacing an otherwise recoverable worker outside the two managed workers', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore({ ...durable('saved'), worker: 'other' });
	expect(info(c, 'other').memoryBudgetBytes).toBe(budget);
	worker('other').minimumWasmBytes = budget + 1;
	await c.stats('saved');
	await c.stats('saved');
	expect(warnings(c)).toHaveLength(1);
	expect(info(c, 'other')).toMatchObject({ restarts: 0, lastMemoryReplacement: null });
});

it('warns once and stops replacing when the freshly loaded pack itself exceeds the budget', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(pack('atlas'));
	const loading = hold((request) => request.op === 'seed');
	worker('reference').minimumWasmBytes = budget + 1;
	await c.stats('atlas');
	await loading.reached;
	worker('reference').minimumWasmBytes = budget + 1;
	loading.release();
	await until(() => info(c, 'reference').restarts >= 1);
	for (let i = 2; i <= 4; i++) {
		worker('reference').minimumWasmBytes = budget + i;
		expect(await c.stats('atlas')).toEqual({ nodes: 3, relationships: 1 });
	}
	expect(warnings(c)).toHaveLength(1);
	expect(info(c, 'reference')).toMatchObject({ status: 'ready', restarts: 1 });
	expect(workers).toHaveLength(2);
});

it('lets four deliberate memory replacements happen in the same minute', async () => {
	const c = tab({ memoryBudgetBytes: budget });
	await c.addStore(durable('workspace'));
	const now = Date.now();
	vi.spyOn(Date, 'now').mockReturnValue(now);
	for (let round = 1; round <= 4; round++) {
		worker('workspace').minimumWasmBytes = budget + 1;
		await c.stats('workspace');
		await until(() => info(c, 'workspace').restarts >= round);
		expect(info(c, 'workspace')).toMatchObject({ status: 'ready', restarts: round, lastFailure: null, lastMemoryReplacement: now });
	}
	expect((await c.query('workspace', 'RETURN 1 AS n')).rows).toEqual([{ n: 1 }]);
});
