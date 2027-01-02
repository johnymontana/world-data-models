// The coordinator against the real engine, with the browser around it faked:
// see testing/rig.ts. Each test names the audit finding it guards.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { RelateDb } from '@relate/relate-wasm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../packs/verified';
import { INTERACTIVE_EXPRESSION_BYTES, type Constellation } from './constellation';
import { storeOpener } from './opener';
import type { StoreSpec } from './types';
import { files, hold, kept, onDisk, ORIGIN, requests, reset, soon, status, tab, until, worker, workers } from './testing/rig';
import { addPack } from './testing/packs';

// The engine is slow to start on a busy machine; no test depends on being quick. The first test takes 0.4 s on an idle
// machine of 4 cores, and 5 to 24 s at a load average of 27 to 55.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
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
		['uuid()', /UUID/],
		['[uuid()]', /UUID/],
		['datetime("2020-01-01T00:00:00[Europe/London]")', /DATETIME/],
		['point({x: 1, y: 2})', /POINT/],
		['vector([1.0, 2.0], 2, FLOAT32)', /VECTOR/]
	])('refuses %s in fork and transfer, naming the property', async (value, reason) => {
		const c = await two();
		await c.execute('a', `CREATE (:V {key: "a", x: "plain text"}), (:V {key: "v", x: ${value}})`);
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

	// Properties that make a map look like a point, a vector or a node.
	const LOOKALIKES = ['srid: 4326, crs: "EPSG:4326"', 'dim: 3, values: [1.0]', 'kind: "k", id: "x1", properties: ["p1"]'];

	it.each(LOOKALIKES)('checks every value next to %s', async (keys) => {
		const c = await two();
		for (const value of ['date("2020-01-01")', '0.0/0.0', 'uuid()']) {
			await c.execute('a', `MATCH (n) DETACH DELETE n`);
			await c.execute('a', `CREATE (:V {key: "v", ${keys}, x: ${value}})`);
			expect(await message(c.transfer(COPY))).toMatch(/"p\.x" is /);
			expect(await message(c.fork('a', 'copy'))).toMatch(/"p\.x" is /);
			await c.removeStore('copy');
			await c.execute('a', `MATCH (v:V) REMOVE v.x CREATE (v)-[:R {${keys}, x: ${value}}]->(:V {key: "w"})`);
			expect(await message(c.fork('a', 'copy'))).toMatch(/"p\.x" is /);
			await c.removeStore('copy');
		}
		// With nothing that would be lost, such a node crosses.
		await c.execute('a', 'MATCH ()-[r]->() REMOVE r.x');
		await c.fork('a', 'copy');
		const all = 'MATCH (v:V) OPTIONAL MATCH (v)-[r]->() RETURN properties(v) AS v, properties(r) AS r ORDER BY v.key';
		expect(await rows(c, 'copy', all)).toEqual(await rows(c, 'a', all));
	});

	it('asks the engine whether a map is a node, and looks beside its properties if not', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:`L1` {key: "v", s: "2020-01-01", kind: "k2"})-[:`T1` {s: "NaN"}]->(:`L1` {key: "w"})');
		const write = 'UNWIND $rows AS row CREATE (:V {t: valueType(row.m)})';
		const read = (r: string) => message(c.transfer({ ...COPY, write, read: `MATCH p = (v)-[r]->() RETURN ${r} AS m` }));
		for (const fine of ['{kind: "k", id: 1, properties: {d: "2020-01-01"}}', 'v', 'r', 'p', '[v, r, {kind: "k", id: 1, properties: 3}, "x1", 1.5]']) expect(await read(fine)).toBe('resolved');
		for (const lost of ['0.0/0.0', 'date("2020-01-01")', 'uuid()', 'point({x: 1, y: 2})']) {
			expect(await read(`{kind: "k", id: 1, properties: {}, v: ${lost}}`)).toMatch(/"m\.v" is /);
			expect(await read(`{kind: "k", id: 1, properties: {v: ${lost}}}`)).toMatch(/"m\.properties\.v" is /);
			expect(await read(`{srid: 1, crs: "x", v: ${lost}}`)).toMatch(/"m\.v" is /);
			expect(await read(`{dim: 2, values: [1.0], v: ${lost}}`)).toMatch(/"m\.v" is /);
		}
		await c.execute('a', 'MATCH (v {key: "v"}) SET v.when = date("2020-01-01")');
		for (const entity of ['v', 'p', '[1, v]', '{a: v}']) expect(await read(entity)).toMatch(/properties\.when" is of type DATE/);
	});

	it.each([
		'MATCH (v:V) RETURN v.d',
		'MATCH (v:V) RETURN DISTINCT v.d, v.key AS k, toUpper( v.d ) /* c */ ORDER BY v.d, v.key LIMIT 5;',
		'MATCH (v:V) RETURN *, v.d // the end',
		'MATCH (v:V) RETURN CASE WHEN v.key = 1 THEN v.d ELSE v.d END, v.d, "a, RETURN 1", v.`d`',
		'MATCH (v:V) RETURN v.d UNION MATCH (w:V) RETURN w.d AS `v.d`',
		'MATCH (v:V) WHERE EXISTS { MATCH (v) RETURN v.d } RETURN v.d, v.d + "1" AS more',
		'MATCH (v:V) WITH v.d AS limit RETURN limit, limit + "x"',
		'CALL db.labels()',
		'CALL db.labels() YIELD label'
	])('takes a read whose results have no names: %s', async (read) => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: 1, d: "2020-01-01"}), (:`2020-01-01`)');
		const write = 'UNWIND $rows AS row CREATE (v:V) SET v.row = toString(keys(row))';
		expect(await message(c.transfer({ ...COPY, read, write }))).toBe('resolved');
	});

	it('takes the text "NaN" where another row has a number', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v", x: "NaN"}), (:V {key: "w", x: 1.5})');
		expect(await message(c.transfer(COPY))).toBe('resolved');
	});

	it('still checks the types of results that have no names', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "2020-01-01", d: date("2020-01-01")})');
		expect(await message(c.transfer({ ...COPY, read: 'MATCH (v:V) RETURN v.key, v.d' }))).toMatch(/"v\.d" is of type DATE/);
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
	it('resumes across a full page of nodes and parallel edges with gaps in the ids', async () => {
		const c = tab({ engineOptions: { expressionMemoryLimit: INTERACTIVE_EXPRESSION_BYTES } });
		await c.addStore(memory('a'));
		await c.execute('a', 'CREATE CONSTRAINT FOR (n:Cell) REQUIRE n.key IS UNIQUE');
		await c.execute('a', 'UNWIND range(0, 10004) AS i CREATE (:Cell {key: 10004-i, value: i})');
		await c.execute('a', 'MATCH (a:Cell {key:0}), (b:Cell {key:1}) UNWIND range(0, 10004) AS i CREATE (a)-[:LINK {w:i}]->(b)');
		await c.execute('a', 'MATCH (a:Cell {key:444}) DELETE a');
		await c.execute('a', 'MATCH ()-[r:LINK {w:123}]->() DELETE r');
		const fork = await c.fork('a', 'copy');
		expect([fork.nodes, fork.relationships]).toEqual([10004, 10004]);
		for (const read of [
			'MATCH (n:Cell) RETURN n.key AS k, n.value AS v ORDER BY k',
			'MATCH (a)-[r:LINK]->(b) RETURN a.key AS a, b.key AS b, r.w AS w ORDER BY w'
		]) expect(await rows(c, 'copy', read)).toEqual(await rows(c, 'a', read));
	});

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

	it('keeps the label order and properties of both endpoints when their labels differ only in order', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:A:B {key: "1", v: 10})-[:R {weight: 3}]->(:B:A {key: "2", v: 20})');
		const fork = await c.fork('a', 'copy');
		expect([fork.nodes, fork.relationships]).toEqual([2, 1]);
		const edge = 'MATCH (a)-[r:R]->(b) RETURN labels(a) AS la, properties(a) AS a, properties(r) AS r, labels(b) AS lb, properties(b) AS b';
		expect(await rows(c, 'copy', edge)).toEqual([
			{ la: ['A', 'B'], a: { key: '1', v: 10 }, r: { weight: 3 }, lb: ['B', 'A'], b: { key: '2', v: 20 } }
		]);
	});

	it('copies isolated nodes without keys once in each label order', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:A:B {v: 1}), (:B:A {v: 2})');
		const fork = await c.fork('a', 'copy');
		expect([fork.nodes, fork.relationships]).toEqual([2, 0]);
		const nodes = 'MATCH (n) RETURN labels(n) AS labels, n.v AS v ORDER BY v';
		expect(await rows(c, 'copy', nodes)).toEqual(await rows(c, 'a', nodes));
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

	it.each(['fork', 'transfer'])('lets its source be read during a %s, in order with writes', async (how) => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "v"})');
		const gate = hold((r, w) => w.id !== 'a' && r.op === 'write');
		const copy: Promise<unknown> = how === 'fork' ? c.fork('a', 'copy') : c.transfer(COPY);
		await gate.reached;
		expect(await soon(count(c, 'a'), 3000)).toBe(1);
		// A write waits for the copy, and a read asked for after it sees it.
		const write = c.execute('a', 'CREATE (:V {key: "late"})');
		const after = count(c, 'a');
		gate.release();
		await soon(copy);
		await write;
		expect(await after).toBe(2);
		expect(await count(c, how === 'fork' ? 'copy' : 'b')).toBe(1);
	});

	it('does not deadlock with a transfer the other way (mutual-transfer-deadlock)', async () => {
		const c = await two();
		await c.execute('a', 'CREATE (:V {key: "a"})');
		await c.execute('b', 'CREATE (:V {key: "b"})');
		await soon(Promise.all([c.transfer(COPY), c.transfer({ ...COPY, from: 'b', to: 'a' })]));
		expect(await soon(count(c, 'a'))).toBe(3);
		expect(await soon(count(c, 'b'))).toBe(2);
	});

	it.each(['write', 'commit'])('reports the outcome when the worker crashes just before its %s reply', async (op) => {
		const c = tab();
		await c.addStore(memory('a'));
		await c.addStore(durable('b'));
		await c.execute('a', 'CREATE (:V {key: "v"})');
		const target = worker('b');
		const receive = target.onmessage!;
		// This worker serves one request at a time. Lose the successful reply on its way back.
		target.onmessage = (event) => {
			if (target.served.at(-1) === op && event.data.ok) target.crash();
			else receive(event);
		};
		const transfer = soon(c.transfer(COPY));
		if (op === 'commit') {
			await expect(transfer).rejects.toMatchObject({ kind: 'outcome-unknown', message: expect.stringContaining('may or may not') });
		} else {
			await expect(transfer).rejects.toMatchObject({ kind: 'worker-died' });
			expect(target.served).not.toContain('commit');
		}
		await until(() => status(c, 'b') === 'ready');
		expect(await rows(c, 'b', 'MATCH (v) RETURN v.key AS key')).toEqual(op === 'commit' ? [{ key: 'v' }] : []);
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

	it('does not keep the results of earlier calls', async () => {
		setFlagsFromString('--expose-gc');
		const gc = runInNewContext('gc') as () => void;
		const c = await two();
		const results: WeakRef<object>[] = [];
		const read = async () => void results.push(new WeakRef((await c.query('a', 'UNWIND range(1, 100) AS i RETURN i')).rows));
		const write = async () => void results.push(new WeakRef((await c.execute('b', 'UNWIND range(1, 100) AS i RETURN i')).rows));
		for (let i = 0; i < 20; i += 1) await read();
		await Promise.all(Array.from({ length: 20 }, read));
		await write();
		await vi.waitFor(() => {
			gc();
			expect(results.filter((r) => r.deref()).length).toBe(0);
		}, 5000);
		expect(results).toHaveLength(41);
	});
});

describe('routing and releasing workers', () => {
	it('routes by key on a read-only snapshot and discards it on close', async ({ onTestFinished }) => {
		// Stand in only for the bundle decoder. The graph, router and coordinator's
		// refusal to write are real. The browser check opens the actual bundle.
		const decoder = vi.spyOn(RelateDb, 'openBundle').mockImplementation((data, preview) => {
			const db = new RelateDb(false, preview);
			const row = db.execute(`CREATE (:Junction {key:'west', loc:point({longitude:0, latitude:0})})
				-[:SEGMENT {key:'one-way', car:true, lengthM:$length}]->
				(:Junction {key:'east', loc:point({longitude:0.001, latitude:0})})`, JSON.stringify({ length: data[0] }));
			if (JSON.parse(row).error) throw new Error(row);
			return db;
		});
		onTestFinished(() => decoder.mockRestore());
		const network = async (length: number): Promise<StoreSpec> => {
			const url = `${ORIGIN}/network.rl`;
			const data = Uint8Array.of(length);
			files.set(url, data);
			return { name: 'network', kind: 'bundle-readonly', preview: 'ontology', worker: 'roads', source: { type: 'bundle', url, sha256: await sha256Hex(data) } };
		};
		const url = `${ORIGIN}/spatial.wasm`;
		const bytes = readFileSync(createRequire(import.meta.url).resolve('@johnymontana/spatially-relate/spatial.wasm'));
		files.set(url, () => new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }));
		const c = tab();
		const info = await c.addStore(await network(125));
		expect(info.status, info.detail).toBe('ready');
		const { Router } = await import('@johnymontana/spatially-relate/bridge');
		const load = vi.spyOn(Router, 'load');
		const free = vi.spyOn(Router.prototype, 'free');
		onTestFinished(() => {
			load.mockRestore();
			free.mockRestore();
		});
		const before = c.snapshot().workers[0]!.wasmBytes;
		const pairs = [['west', 'east'], ['east', 'west']] as const;
		await expect(c.routeDistances('network', pairs, 'https://elsewhere.invalid/a.wasm')).rejects.toThrow(/origin/);
		expect(requests).not.toContain('https://elsewhere.invalid/a.wasm');
		expect(requests).not.toContain(url);
		expect(await c.routeDistances('network', pairs, '/spatial.wasm')).toEqual([125, null]);
		expect(c.snapshot().workers[0]!.wasmBytes).toBeGreaterThan(before);
		await expect(c.routeDistances('network', [['west', 'missing']], url)).rejects.toThrow(/unknown-junction/);
		expect(await c.routeDistances('network', pairs, url)).toEqual([125, null]);
		await expect(c.execute('network', 'CREATE (:X)')).rejects.toThrow(/read-only/);
		expect(await count(c, 'network')).toBe(2);
		expect(load).toHaveBeenCalledTimes(1);
		expect(free).not.toHaveBeenCalled();
		await c.removeStore('network');
		expect(free).toHaveBeenCalledTimes(1);
		await c.addStore(await network(250));
		expect(await c.routeDistances('network', pairs, url)).toEqual([250, null]);
		expect(load).toHaveBeenCalledTimes(2);
		expect(requests.filter((r) => r === url)).toHaveLength(1);
		await c.removeStore('network');
		expect(free).toHaveBeenCalledTimes(2);
		await c.releaseWorker('roads');
		expect(c.snapshot().workers).toEqual([]);
		expect(workers[0]!.terminated).toBe(true);
	});

	it('keeps a worker while it still has a store and refuses to cache a writable graph', async () => {
		const c = tab();
		await c.addStore(memory('a', 'w'));
		await c.addStore(memory('b', 'w'));
		await c.removeStore('a');
		await c.releaseWorker('w');
		await expect(c.routeDistances('b', [['a', 'b']], '/spatial.wasm')).rejects.toThrow(/read-only/);
		expect(await count(c, 'b')).toBe(0);
		await c.removeStore('b');
		await c.releaseWorker('w');
		await c.releaseWorker('w');
		expect(workers[0]!.terminated).toBe(true);
	});

	it('releases an unused worker even during recovery and leaves a new visit alone', async () => {
		const c = tab();
		await c.addStore(memory('a'));
		await c.removeStore('a');
		const gate = hold((r) => r.op === 'boot');
		const recovery = c.injectFailure('a', 'trap');
		await gate.reached;
		await c.releaseWorker('a');
		gate.release();
		await c.addStore(memory('a'));
		await soon(recovery);
		expect(workers.map((w) => w.terminated)).toEqual([true, true, false]);
		expect(await count(c, 'a')).toBe(0);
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
		const durablePack: StoreSpec = { ...durable('kept'), source: source('sample') };
		await c.addStore(durablePack);
		const mark = () => c.snapshot().stores.find((s) => s.name === 'kept');
		await c.restartWorker('kept');
		expect(mark()).toMatchObject({ detail: 'Recovered: reopened from disk.', placeholder: true });
		// The mark belongs to the contents on disk, whatever has become of the pack.
		for (const now of [() => Promise.reject(new TypeError('offline')), () => new Promise<Response>(() => {})]) {
			files.set(`${ORIGIN}/packs/sample/manifest.json`, now);
			await soon(c.restartWorker('kept'));
			expect(mark()).toMatchObject({ status: 'ready', placeholder: true, nodes: 3 });
		}
		addPack('sample', { manifest: { placeholder: false } });
		await c.restartWorker('kept');
		expect(mark()).toMatchObject({ placeholder: true });
		kept.clear();
		await c.restartWorker('kept');
		expect(mark()).toMatchObject({ status: 'ready', placeholder: 'unknown' });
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

describe('transaction', () => {
	it('writes every statement or none, and records the bookmark of its commit', async () => {
		const c = await two();
		const before = (await c.execute('a', 'CREATE (:V {key: "v"})')).bookmark;
		const mixed = [{ cypher: 'CREATE (:V {key: "w"})' }, { cypher: 'UNWIND $rows AS row CREATE (:V {key: row.key})', rowsJson: '[{"key":"x"},{"key":"y"}]' }];
		expect(await message(c.transaction('a', [...mixed, { cypher: 'this is no statement' }]))).not.toBe('resolved');
		expect([await count(c, 'a'), c.snapshot().stores[0]!.bookmark]).toEqual([1, before]);
		const result = await c.transaction('a', mixed);
		expect(result.stats.nodes_created).toBe(3);
		expect(await count(c, 'a')).toBe(4);
		expect(result.bookmark).not.toBe(before);
		expect(c.snapshot().stores[0]!.bookmark).toBe(result.bookmark);
	});

	it('is refused on reference data', async () => {
		addPack('p');
		const c = tab();
		await c.addStore({ name: 'p', kind: 'bundle-readonly', worker: 'p', source: { type: 'pack', url: `${ORIGIN}/packs/p/manifest.json` } });
		await expect(c.transaction('p', [{ cypher: 'CREATE (:V)' }])).rejects.toThrow('read-only');
	});
});

describe('durable stores that may not exist', () => {
	const ifThere = (name: string): StoreSpec => ({ ...durable(name), create: 'never' });
	const now = (name: string): StoreSpec => ({ ...durable(name), create: 'now' });

	it.each(['another opener', 'addStore'])('uses the store %s created after this opener found nothing', async (via) => {
		const c = tab();
		const open = storeOpener(c);
		expect((await open(ifThere('a'))).status).toBe('absent');
		const created = via === 'addStore' ? await c.addStore(now('a')) : await storeOpener(c)(now('a'));
		expect(created.status).toBe('ready');
		// Bound the regression even if an immediate retry would starve timers.
		const release = c.waitForRelease.bind(c);
		vi.spyOn(c, 'waitForRelease').mockImplementationOnce(release).mockRejectedValue(new Error('waited twice for the same release'));
		expect(await open(now('a'))).toBe(created);
		expect(await open(ifThere('a'))).toBe(created);
	});

	it('does not even request the name of a store with no files', async () => {
		const lock = vi.spyOn(navigator.locks, 'request');
		try {
			expect((await tab().addStore(ifThere('a'))).status).toBe('absent');
			expect(lock).not.toHaveBeenCalled();
		} finally {
			lock.mockRestore();
		}
	});

	it('reports a failed look at the files as a failure, not an absent store', async () => {
		const directory = vi.spyOn(navigator.storage, 'getDirectory').mockRejectedValueOnce(new Error('storage denied'));
		try {
			expect(await tab().addStore(ifThere('a'))).toMatchObject({ status: 'failed', detail: 'storage denied' });
			expect((await tab().addStore(now('a'))).status).toBe('ready');
		} finally {
			directory.mockRestore();
		}
	});

	it('creates no files for a store that is only to be opened, loads no engine and keeps no lock', async () => {
		const c = tab();
		expect((await c.addStore(ifThere('a'))).status).toBe('absent');
		expect([c.has('a'), onDisk(), workers.length, requests]).toEqual([false, [], 0, []]);
		// The name is free, in this tab and in another.
		expect((await tab().addStore(now('a'))).status).toBe('ready');
		expect(onDisk()).toEqual(['wdm-a']);
		expect((await c.addStore(ifThere('a'))).status).toBe('owned-elsewhere');
	});

	it('deletes a store with its files and its mark, and leaves its neighbour in the worker alone', async () => {
		const c = tab();
		await c.addStore(durable('a', 'w'));
		await c.addStore(durable('b', 'w'));
		await c.execute('a', 'CREATE (:V)');
		await c.execute('b', 'CREATE (:V)');
		kept.set('wdm:placeholder:a', 'true');
		const version = c.version('b');
		// What is queued on it is finished first.
		const last = c.execute('a', 'CREATE (:V)');
		await c.deleteStore('a');
		await last;
		expect([onDisk(), kept.size, c.has('a'), c.version('b'), await count(c, 'b')]).toEqual([['wdm-b'], 0, false, version, 1]);
		expect(await c.addStore(durable('a', 'w'))).toMatchObject({ status: 'ready', nodes: 0 });
	});

	it('refuses to delete what another tab owns, and what has no files', async () => {
		const [one, other] = [tab(), tab()];
		await one.addStore(durable('a'));
		await one.execute('a', 'CREATE (:V)');
		await other.addStore(durable('a'));
		await expect(other.deleteStore('a')).rejects.toThrow(/not deleted, because another tab owns it: Open in another tab/);
		expect([await count(one, 'a'), onDisk()]).toEqual([1, ['wdm-a']]);
		await other.addStore(memory('m'));
		await expect(other.deleteStore('m')).rejects.toThrow('no files');
	});

	it.each([['never', ifThere], ['now', now]] as const)('does not make a deleted store again in a tab that waited for it (create: %s)', async (_, spec) => {
		const [one, other] = [tab(), tab()];
		await one.addStore(durable('a'));
		await other.addStore(spec('a'));
		expect(status(other, 'a')).toBe('owned-elsewhere');
		await one.deleteStore('a');
		await until(() => !other.has('a'));
		expect(onDisk()).toEqual([]);
	});

	it('gives the store, without its files, to a tab that asked while it was being deleted', async () => {
		const [one, other] = [tab(), tab()];
		await one.addStore(durable('a'));
		await other.addStore(ifThere('a'));
		const closing = hold((request) => request.op === 'close');
		const deleted = one.deleteStore('a');
		await closing.reached;
		other.takeOver('a');
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(status(other, 'a')).toBe('owned-elsewhere');
		closing.release();
		await soon(deleted);
		await until(() => !other.has('a'));
		expect(onDisk()).toEqual([]);
	});

	it('does not delete a store that was handed over before its turn came', async () => {
		const [one, other] = [tab(), tab()];
		await one.addStore(durable('a'));
		await one.execute('a', 'CREATE (:V)');
		await other.addStore(ifThere('a'));
		const closing = hold((request) => request.op === 'close');
		other.takeOver('a');
		await closing.reached;
		const refused = message(one.deleteStore('a'));
		closing.release();
		expect(await soon(refused)).toMatch(/not deleted, because another tab owns it/);
		await until(() => status(other, 'a') === 'ready');
		expect(await count(other, 'a')).toBe(1);
	});

	it('can delete a store that failed to open', async () => {
		const c = tab();
		await c.addStore(durable('a'));
		await c.removeStore('a');
		files.set(`${ORIGIN}/engine.wasm`, () => new Response('', { status: 503 }));
		const broken = tab();
		expect((await broken.addStore(ifThere('a'))).status).toBe('failed');
		await broken.deleteStore('a');
		expect(onDisk()).toEqual([]);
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

	it('gives up a store whose pack is still downloading, and does not keep the download', async () => {
		addPack('slow');
		const part = `${ORIGIN}/packs/slow/nodes.A.jsonl`;
		const text = files.get(part) as string;
		let arrive!: (response: Response) => void;
		files.set(part, () => new Promise<Response>((resolve) => (arrive = resolve)));
		const spec: StoreSpec = { ...durable('w'), source: { type: 'pack', url: '/packs/slow/manifest.json' } };
		const [one, other] = [tab(), tab()];
		const first = one.addStore(spec);
		await until(() => requests.includes(part));
		await other.addStore(spec);
		files.set(part, text);
		other.takeOver('w');
		await until(() => status(other, 'w') === 'ready');
		await soon(first);
		expect(status(one, 'w')).toBe('owned-elsewhere');
		// The first tab's download ends now. Nothing waits for it, and the worker is well.
		arrive(new Response(text));
		one.takeOver('w');
		await until(() => status(one, 'w') === 'ready');
		expect(one.snapshot().stores[0]).toMatchObject({ nodes: 3 });
		expect(one.snapshot().workers[0]).toMatchObject({ restarts: 0 });
	});

	it('removes a store whose pack is still downloading at once', async () => {
		addPack('slow');
		files.set(`${ORIGIN}/packs/slow/nodes.A.jsonl`, () => new Promise<Response>(() => {}));
		const c = tab();
		const adding = c.addStore({ name: 'slow', kind: 'bundle-readonly', worker: 'w', source: { type: 'pack', url: '/packs/slow/manifest.json' } });
		await until(() => requests.some((r) => r.endsWith('nodes.A.jsonl')));
		await soon(c.removeStore('slow'), 5000);
		await soon(adding);
		expect(c.snapshot().stores).toEqual([]);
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
		await until(() => owner()[1]!);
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
		await until(() => all.slice(1).some((t) => status(t, 'w') === 'ready'));
		// Time for the other one to take it too, if it could.
		await new Promise((resolve) => setTimeout(resolve, 300));
		const states = all.map((t) => status(t, 'w'));
		expect(states[0]).toBe('owned-elsewhere');
		expect(states.filter((s) => s === 'ready')).toHaveLength(1);
	});

	// Every order of the tabs' ids, which are random, and every pair that asks at once. Each order starts four engines,
	// so each is a test of its own, with a time limit of its own.
	it.each(['azyb', 'bzya', 'zayb', 'yabz', 'abyz', 'zyba'])('forgets a request that lost to another, ids %s (takeover-three-tabs-wrong-tab)', async (ids) => {
		const next = [...ids];
		const random = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => next.shift() as ReturnType<Crypto['randomUUID']>);
		const all = [tab(), tab(), tab(), tab()];
		for (const t of all) await t.addStore(durable('w'));
		random.mockRestore();
		const owners = () => all.flatMap((t, i) => (status(t, 'w') === 'ready' ? [i] : []));
		all[1]!.takeOver('w');
		all[2]!.takeOver('w');
		await until(() => owners().length === 1 && owners()[0] !== 0);
		for (const asker of [3, 0, 1, 3, 0, 3, 2, 3]) {
			const before = owners()[0];
			if (before === asker) continue;
			await new Promise((resolve) => setTimeout(resolve, 30));
			all[asker]!.takeOver('w');
			// The old owner shows "ready" until its store is closed, which takes a while on a busy machine.
			await until(() => owners().length === 1 && owners()[0] !== before);
			await new Promise((resolve) => setTimeout(resolve, 60));
			await until(() => owners().length === 1);
			expect(owners(), `ids ${ids}`).toEqual([asker]);
		}
	});
});
