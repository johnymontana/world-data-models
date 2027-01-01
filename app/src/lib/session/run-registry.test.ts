// The registry's Cypher against the real engine, in memory, under Node.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, expect, test, vi } from 'vitest';
import { RuntimeError, type ConstellationState, type Params } from '../runtime';
import { canonicalJson, inputsHash, RunRegistry, type NewRun, type RegistryRuntime } from './run-registry';

// Whichever test asks the engine first also waits for it to start: 0.2 s on an idle machine of 4 cores, 1.6 to 3.7 s at a
// load average of 27 to 42, and once more than the default limit of 5 s.
vi.setConfig({ testTimeout: 30_000 });
/** For `vi.waitFor`, which gives up after 1 s unless told otherwise. */
const WAIT = { timeout: 10_000 };
beforeAll(() => {
	initSync({ module: readFileSync(createRequire(import.meta.url).resolve('@relate/relate-wasm/relate_bg.wasm')) });
});

type Status = 'ready' | 'owned-elsewhere';

/** One in-memory store behind the coordinator's interface, which can be taken away. */
function setup(initial: Status = 'ready') {
	const db = new RelateDb(false, undefined, {});
	let status = initial;
	/** Set to make every write of a run fail as a full disk would, with the store still `ready`. */
	const writes = { fail: false, attempts: 0 };
	const listeners = new Set<(state: ConstellationState) => void>();
	const state = () => ({ stores: [{ name: 'workspace', status }] }) as ConstellationState;
	const run = async (store: string, cypher: string, params?: Params) => {
		if (store !== 'workspace' || status !== 'ready') throw new RuntimeError('unavailable', `store "${store}" is ${status}`);
		if (cypher.includes('MERGE (r:Run ')) {
			writes.attempts += 1;
			if (writes.fail) throw new RuntimeError('host', 'the write failed');
		}
		const envelope = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
		if (envelope.error) throw new RuntimeError('engine', envelope.error);
		return { columns: envelope.columns, rows: envelope.rows, elapsedMs: 0 };
	};
	const runtime: RegistryRuntime = {
		query: run,
		execute: run,
		subscribe: (listener) => {
			listeners.add(listener);
			listener(state());
			return () => listeners.delete(listener);
		}
	};
	return {
		registry: new RunRegistry(runtime, async () => {}),
		writes,
		run: (cypher: string) => run('workspace', cypher),
		become(next: Status) {
			status = next;
			for (const listener of [...listeners]) listener(state());
		}
	};
}

const example = (over: Partial<NewRun> = {}): NewRun => ({
	model: { crate: 'wdm-fair', version: '0.1.0', sha256: 'aa' },
	scenario: { id: 'ssp245', label: 'SSP2-4.5' },
	inputs: { edits: [{ kind: 'scale', species: 'CH4', from: 2030, to: 2050, factor: 0.5 }], baseline: { from: 1850, to: 1900 } },
	packs: [{ name: 'scenarios', sha256: 'bb' }],
	summary: [
		{ name: 'warming 2081-2100 p50', value: 2.5, unit: '°C' },
		{ name: 'warming 2081-2100 p5', value: 1.875, unit: '°C' }
	],
	...over
});

test('the hash depends on content, not on key or pack order, and not on the results', async () => {
	expect(canonicalJson({ b: [{ d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[{"c":2,"d":1}]}');
	const two = [{ name: 'a', sha256: '1' }, { name: 'b', sha256: '2' }];
	const base = await inputsHash(example({ packs: two }));
	expect(await inputsHash(example({ packs: two.toReversed(), summary: [] }))).toBe(base);
	expect(await inputsHash(example({ packs: two, scenario: { id: 'ssp126', label: '' } }))).not.toBe(base);
	expect(await inputsHash(example({ packs: two, inputs: {} }))).not.toBe(base);
});

test('a recorded run reads back as it was written', async () => {
	const { registry, run } = setup();
	const record = await registry.record(example());
	expect(record.stored).toBe(true);
	expect(await registry.get(record.id)).toEqual(record);
	expect(await registry.list()).toEqual({ runs: [record], available: true, reason: '' });
	expect(await registry.get('no-such-run')).toBeNull();
	const shape = await run('MATCH (r:Run)-[e]->(n) RETURN type(e) AS type, count(n) AS n ORDER BY type');
	expect(shape.rows).toEqual([
		{ type: 'OF_SCENARIO', n: 1 },
		{ type: 'PRODUCED', n: 2 },
		{ type: 'USED_MODEL', n: 1 },
		{ type: 'USED_PACK', n: 1 }
	]);
});

test('runs share model, pack and scenario nodes, and can be filtered', async () => {
	const { registry, run } = setup();
	// The Stores page may have copied the scenario here first, with more properties.
	await run('CREATE (:ScenarioRef {key: "ssp245", name: "kept", code: "SSP2-4.5"})');
	vi.useFakeTimers({ now: 0, toFake: ['Date'] });
	const first = await registry.record(example());
	vi.setSystemTime(1000);
	const second = await registry.record(example({ scenario: { id: 'ssp126', label: 'SSP1-2.6' } }));
	vi.setSystemTime(2000);
	const bare = await registry.record(example({ scenario: null, packs: [], summary: [], model: { crate: 'wdm-ebm', version: '1', sha256: 'c' } }));
	vi.useRealTimers();
	const ids = async (filter?: object) => (await registry.list(filter)).runs.map((r) => r.id);
	expect(await ids()).toEqual([bare.id, second.id, first.id]);
	expect(await ids({ limit: 1 })).toEqual([bare.id]);
	expect(await ids({ scenario: 'ssp245' })).toEqual([first.id]);
	expect(await ids({ crate: 'wdm-ebm' })).toEqual([bare.id]);
	expect(await ids({ inputsHash: second.inputsHash })).toEqual([second.id]);
	expect(await registry.get(bare.id)).toEqual(bare);
	const counts = await run('MATCH (n) WHERE n:PackVersion OR n:ModelVersion OR n:ScenarioRef RETURN labels(n)[0] AS label, count(n) AS n ORDER BY label');
	expect(counts.rows).toEqual([{ label: 'ModelVersion', n: 2 }, { label: 'PackVersion', n: 1 }, { label: 'ScenarioRef', n: 2 }]);
	expect((await run('MATCH (s:ScenarioRef {key: "ssp245"}) RETURN s.name AS name')).rows).toEqual([{ name: 'kept' }]);
});

test('a run waits while another tab owns the workspace, and is stored once it is free', async () => {
	const { registry, run, become } = setup('owned-elsewhere');
	const record = await registry.record(example());
	expect(record.stored).toBe(false);
	expect(await registry.list()).toEqual({ runs: [record], available: false, reason: 'store "workspace" is owned-elsewhere' });
	expect(await registry.get(record.id)).toEqual(record);
	become('ready');
	await vi.waitFor(async () => expect((await run('MATCH (r:Run) RETURN count(r) AS n')).rows).toEqual([{ n: 1 }]), WAIT);
	await vi.waitFor(async () => expect((await registry.list()).runs).toEqual([{ ...record, stored: true }]), WAIT);
});

test('while writes fail on a ready store, retries back off one timer at a time', async () => {
	const { registry, run, writes } = setup();
	writes.fail = true;
	vi.useFakeTimers();
	try {
		const records = [await registry.record(example()), await registry.record(example()), await registry.record(example())];
		expect(records.map((r) => r.stored)).toEqual([false, false, false]);
		expect(vi.getTimerCount()).toBe(1);
		const revision = registry.revision.get();
		writes.attempts = 0;
		// Rounds of three after 1, 2, 4 and 8 seconds.
		const perSecond: number[] = [];
		for (let second = 1; second <= 15; second += 1) {
			const before = writes.attempts;
			await vi.advanceTimersByTimeAsync(1000);
			perSecond.push(writes.attempts - before);
			expect(vi.getTimerCount()).toBe(1);
		}
		expect(perSecond).toEqual([3, 0, 3, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 3]);
		// Nothing was recorded or stored, so nobody is told to list again.
		expect(registry.revision.get()).toBe(revision);

		// The wait stops growing at a minute, and the runs are not given up.
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		writes.fail = false;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(vi.getTimerCount()).toBe(0);
		expect((await registry.list()).runs.map((r) => r.stored)).toEqual([true, true, true]);
		expect((await run('MATCH (r:Run) RETURN count(r) AS n')).rows).toEqual([{ n: 3 }]);

		// A success starts the next wait from one second again.
		writes.fail = true;
		await registry.record(example());
		writes.fail = false;
		await vi.advanceTimersByTimeAsync(1000);
		expect((await registry.list()).runs.every((r) => r.stored)).toBe(true);
	} finally {
		vi.useRealTimers();
	}
});

test('a store that is replaced while a retry is pending is written to as soon as it is back', async () => {
	const { registry, writes, become } = setup();
	writes.fail = true;
	vi.useFakeTimers();
	try {
		await registry.record(example());
		become('owned-elsewhere');
		writes.fail = false;
		become('ready');
		await vi.advanceTimersByTimeAsync(0);
		expect((await registry.list()).runs.map((r) => r.stored)).toEqual([true]);
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

test('a statement the engine refuses is an error, not something to wait for', async () => {
	const { registry, run } = setup();
	await registry.record(example());
	await run('MATCH (n:Run) SET n.inputs = "not json"');
	await expect(registry.list()).rejects.toThrow(SyntaxError);
	await expect(registry.record(example({ summary: [{ name: 'x', value: 1, unit: { not: 'text' } as never }] }))).rejects.toThrow();
	expect((await run('MATCH (r:Run) RETURN count(r) AS n')).rows).toEqual([{ n: 1 }]);
});

test('a run can be pinned with a label and a state, listed by that, and unpinned', async () => {
	const { registry } = setup();
	const plain = await registry.record(example());
	const kept = await registry.record(example({ scenario: { id: 'ssp126', label: 'SSP1-2.6' } }));
	expect(kept.pin).toBeNull();
	await registry.setPin(kept.id, { label: 'Low', state: { ch4: 0.5 } });
	const { runs } = await registry.list({ pinned: true });
	expect(runs.map((r) => r.id)).toEqual([kept.id]);
	expect(runs[0]).toEqual({ ...kept, pin: { label: 'Low', state: { ch4: 0.5 }, pinnedAt: runs[0]!.pin!.pinnedAt } });
	expect((await registry.get(plain.id))!.pin).toBeNull();
	await registry.setPin(kept.id, null);
	expect((await registry.list({ pinned: true })).runs).toEqual([]);
	expect(await registry.get(kept.id)).toEqual(kept);
});

test('a run pinned while it waits for the store is stored with its pin', async () => {
	const { registry, become } = setup('owned-elsewhere');
	const record = await registry.record(example());
	await registry.setPin(record.id, { label: 'Later' });
	expect((await registry.list({ pinned: true })).runs.map((r) => r.pin!.label)).toEqual(['Later']);
	become('ready');
	await vi.waitFor(async () => expect((await registry.get(record.id))!.stored).toBe(true), WAIT);
	expect((await registry.get(record.id))!.pin).toMatchObject({ label: 'Later', state: null });
});
