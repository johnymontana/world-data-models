// Durable stores use real Wasm behind the rig's in-memory OPFS stand-in.
// The Chromium probe in docs/spikes/02-multi-store.md measures actual replay.
import { RelateDb } from '@relate/relate-wasm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addPack } from './testing/packs';
import { hold, reset, tab, worker } from './testing/rig';

vi.setConfig({ testTimeout: 90_000 });
beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

const store = { name: 'saved', worker: 'disk', kind: 'opfs' } as const;
const insert = 'UNWIND range(1, $n) AS i CREATE (:Cell {key: i})';
const checkpoints = () => worker('disk').served.filter((op) => op === 'checkpoint').length;

it('checkpoints only a confirmed large durable write, once, while it still holds its queue place', async () => {
	const c = tab();
	await c.addStore(store);
	const first = await c.execute('saved', insert, { n: 9999 });
	expect(checkpoints()).toBe(0);

	const gate = hold((message) => message.op === 'checkpoint');
	const sent = vi.spyOn(worker('disk'), 'postMessage');
	const writing = c.transaction('saved', [
		{ cypher: insert, params: { n: 5000 } },
		{ cypher: insert, params: { n: 5000 } }
	]);
	const reading = c.query('saved', 'MATCH (n) RETURN count(n) AS n');
	await gate.reached;
	try {
		// Let every queued promise callback run before looking for the read.
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(sent.mock.calls.map(([message]) => message.op)).toEqual(['write', 'checkpoint']);
		expect(c.snapshot().stores[0]!.bookmark).not.toBe(first.bookmark);
	} finally {
		gate.release();
	}
	const result = await writing;
	expect(result.bookmark).toBeTruthy();
	expect(c.snapshot().stores[0]!.bookmark).toBe(result.bookmark);
	expect((await reading).rows).toEqual([{ n: 19_999 }]);
	expect(checkpoints()).toBe(1);
	expect(c.snapshot().log.filter((entry) => entry.level === 'warn')).toEqual([]);

	await c.execute('saved', 'MATCH (n) DELETE n');
	expect(checkpoints()).toBe(2);
	await expect(c.transaction('saved', [{ cypher: insert, params: { n: 10_001 } }, { cypher: 'RETURN 1/0' }])).rejects.toThrow();
	expect(await c.stats('saved')).toEqual({ nodes: 0, relationships: 0 });
	expect(checkpoints()).toBe(2);
});

it('counts changes across transfer chunks and checkpoints after commit, never on a memory handle', async () => {
	const c = tab();
	await c.addStore(store);
	await c.addStore({ name: 'scratch', worker: 'ram', kind: 'memory' });
	await c.execute('scratch', insert, { n: 10_001 });
	expect(worker('ram').served).not.toContain('checkpoint');
	const report = await c.transfer({
		from: 'scratch',
		read: 'MATCH (n:Cell) RETURN n.key AS key',
		to: 'saved',
		write: 'UNWIND $rows AS row CREATE (:Cell {key: row.key})',
		chunkSize: 5000
	});
	expect(report).toMatchObject({ rows: 10_001, chunks: 3 });
	expect(worker('disk').served.slice(-7)).toEqual(['begin', 'write', 'write', 'write', 'commit', 'checkpoint', 'stats']);
	expect(c.snapshot().stores[0]!.nodes).toBe(report.rows);
});

it('counts relationships too when seeding an empty durable store and leaves it alone on reopen', async () => {
	addPack('cells', { nodes: Array.from({ length: 9998 }, (_, i) => ({ key: i ? String(i) : 'a' })) });
	const c = tab();
	const spec = { ...store, source: { type: 'pack', url: '/packs/cells/manifest.json' } } as const;
	expect(await c.addStore(spec)).toMatchObject({ status: 'ready', nodes: 9999, relationships: 1 });
	expect(checkpoints()).toBe(1);
	await c.removeStore('saved');
	expect(await c.addStore(spec)).toMatchObject({ status: 'ready', nodes: 9999, relationships: 1 });
	expect(checkpoints()).toBe(1);
});

it('reports a checkpoint refusal without losing the confirmed write or its bookmark', async () => {
	const c = tab();
	await c.addStore(store);
	const execute = RelateDb.prototype.execute;
	vi.spyOn(RelateDb.prototype, 'execute').mockImplementation(function (this: RelateDb, query, params, options) {
		return query === 'CALL db.checkpoint()' ? JSON.stringify({ rows: [{ success: false }] }) : execute.call(this, query, params, options);
	});
	const result = await c.execute('saved', insert, { n: 10_001 });
	expect(result.bookmark).toBeTruthy();
	expect(c.snapshot().stores[0]!.bookmark).toBe(result.bookmark);
	expect(c.snapshot().log).toContainEqual(expect.objectContaining({ level: 'warn', message: expect.stringMatching(/saved: write committed.*checkpoint failed/) }));
	expect(await c.stats('saved')).toEqual({ nodes: 10_001, relationships: 0 });
});

it('keeps the successful result if the worker goes away between commit and checkpoint', async () => {
	const c = tab();
	await c.addStore(store);
	const gate = hold((message) => message.op === 'checkpoint');
	const writing = c.execute('saved', insert, { n: 10_001 });
	await gate.reached;
	const restart = c.restartWorker('disk');
	gate.release();
	expect((await writing).bookmark).toBeTruthy();
	await restart;
	expect(c.snapshot().log).toContainEqual(expect.objectContaining({ level: 'warn', message: expect.stringContaining('checkpoint failed') }));
	expect(await c.stats('saved')).toEqual({ nodes: 10_001, relationships: 0 });
});
