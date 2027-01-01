// The registry's Cypher against the real engine, in memory, under Node.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync, RelateDb } from '@relate/relate-wasm';
import { beforeAll, expect, test, vi } from 'vitest';
import { RuntimeError, type ConstellationState, type Params } from '../runtime';
import { canonicalJson, inputsHash, RunRegistry, type NewRun, type RegistryRuntime } from './run-registry';

// Whichever test asks the engine first also waits for it to start: 0.2 s on an idle machine of 4 cores, and 1 to
// 13 s at a load average of 27 to 55.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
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
	const writes = { fail: false, attempts: 0, during: null as ((id: string) => void) | null };
	const listeners = new Set<(state: ConstellationState) => void>();
	const state = () => ({ stores: [{ name: 'workspace', status }] }) as ConstellationState;
	const execute = async (_store: string, cypher: string, params?: Params) => {
		const envelope = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : null));
		if (envelope.error) throw new RuntimeError('engine', envelope.error);
		return { columns: envelope.columns, rows: envelope.rows, elapsedMs: 0 };
	};
	const run = async (store: string, cypher: string, params?: Params) => {
		if (store !== 'workspace' || status !== 'ready') throw new RuntimeError('unavailable', `store "${store}" is ${status}`);
		if (cypher.includes('MERGE (r:Run ')) {
			writes.attempts += 1;
			writes.during?.((params!.run as { key: string }).key);
			if (writes.fail) throw new RuntimeError('host', 'the write failed');
		}
		return execute(store, cypher, params);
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
		/** Of another tab, which has the same store open all along. */
		owner: new RunRegistry({ query: execute, execute, subscribe: () => () => {} }, async () => {}),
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

test('deleting a run removes its results, and leaves the other runs and every node they use', async () => {
	const { registry, run } = setup();
	const kept = await registry.record(example());
	const gone = await registry.record(example({ summary: [{ name: 'a', value: 1, unit: 'K' }] }));
	const other = await registry.record(example({ scenario: null, packs: [], summary: [], model: { crate: 'wdm-ebm', version: '1', sha256: 'c', name: 'budyko-ebm' } }));
	await registry.setPin(gone.id, { label: 'Pinned' });
	const before = registry.revision.get();
	await registry.remove(gone.id);
	expect(registry.revision.get()).toBeGreaterThan(before);
	expect(await registry.get(gone.id)).toBeNull();
	expect(await registry.get(kept.id)).toEqual(kept);
	expect(await registry.get(other.id)).toEqual(other);
	const count = async (label: string) => (await run(`MATCH (n:${label}) RETURN count(n) AS n`)).rows[0]!.n;
	expect(await count('RunResult')).toBe(2);
	expect([await count('ModelVersion'), await count('PackVersion'), await count('ScenarioRef')]).toEqual([2, 1, 1]);
	// A run without results goes too, and an unknown one is not an error.
	await registry.remove(other.id);
	await registry.remove('no-such-run');
	expect((await registry.list()).runs).toEqual([kept]);
});

test('a run removed while it waits is never stored', async () => {
	const { registry, run, become } = setup('owned-elsewhere');
	const gone = await registry.record(example());
	const kept = await registry.record(example());
	await registry.remove(gone.id);
	expect((await registry.list()).runs.map((r) => r.id)).toEqual([kept.id]);
	await expect(registry.remove('stored elsewhere')).rejects.toThrow('owned-elsewhere');
	become('ready');
	await vi.waitFor(async () => expect((await registry.list()).runs.map((r) => r.stored)).toEqual([true]), WAIT);
	expect((await run('MATCH (r:Run) RETURN collect(r.key) AS ids')).rows).toEqual([{ ids: [kept.id] }]);
});

test('a run removed while it is being written does not come back', async () => {
	const { registry, run, writes } = setup();
	const kept = await registry.record(example());
	let removing: Promise<void> | undefined;
	writes.during = (id) => (removing = registry.remove(id));
	await registry.record(example());
	expect(removing).toBeDefined();
	await removing;
	expect((await run('MATCH (v:RunResult) RETURN count(v) AS n')).rows).toEqual([{ n: 2 }]);
	expect((await registry.list()).runs.map((r) => r.id)).toEqual([kept.id]);
});

test('the same run is recorded once, unless it lacks a result that is asked for', async () => {
	const { registry } = setup();
	const first = await registry.recordOnce(example());
	expect(await registry.recordOnce(example())).toEqual(first);
	const more = await registry.recordOnce(example({ summary: [...example().summary, { name: 'concentration:CO2 2081-2100 p50', value: 500, unit: 'ppm' }] }));
	expect(more!.id).not.toBe(first!.id);
	expect(more!.inputsHash).toBe(first!.inputsHash);
	expect(await registry.recordOnce(example({ inputs: {} }), () => false)).toBeNull();
	expect((await registry.list()).runs).toHaveLength(2);
});

test('runs of two models in one crate are told apart, and a run from before models were named is FaIR’s', async () => {
	const { registry, run, become } = setup();
	const ebm = (name: string) => example({ scenario: null, packs: [], model: { crate: 'wdm-ebm', version: '1', sha256: 'c', name }, inputs: { run: name } });
	const latitude = await registry.record(ebm('budyko-ebm'));
	await registry.record(ebm('two-layer-ebm'));
	const old = await registry.record(example());
	await run('MATCH (r:Run)-[:USED_MODEL]->(:ModelVersion {crate: "wdm-fair"}) SET r.model = null');
	expect((await registry.list({ model: 'budyko-ebm' })).runs).toEqual([latitude]);
	expect((await registry.list({ model: 'fair' })).runs).toEqual([old]);
	expect(await registry.kinds()).toEqual({
		total: 3,
		scenarios: [{ id: 'ssp245', label: 'SSP2-4.5' }],
		models: [{ crate: 'wdm-ebm', name: 'budyko-ebm' }, { crate: 'wdm-ebm', name: 'two-layer-ebm' }, { crate: 'wdm-fair', name: 'fair' }]
	});
	become('owned-elsewhere');
	expect(await registry.kinds()).toEqual({ total: 0, scenarios: [], models: [] });
});

test('a store that becomes readable between lookup and write still keeps one copy', async () => {
	const { registry, owner, become, writes } = setup('owned-elsewhere');
	const known = await owner.recordOnce(example());
	const result = await registry.recordOnce(example(), () => {
		become('ready');
		return true;
	});
	expect((await registry.list()).runs).toEqual([known]);
	expect(result).toEqual(known);
	expect(writes.attempts).toBe(0);
});

test('a new run is saved once when the store becomes readable between lookup and write', async () => {
	const { registry, become, writes } = setup('owned-elsewhere');
	const result = await registry.recordOnce(example(), () => {
		become('ready');
		return true;
	});
	expect(result?.stored).toBe(true);
	expect((await registry.list()).runs).toEqual([result]);
	expect(writes.attempts).toBe(1);
});

test('a run that waited to be recorded once is dropped for the same run from another tab, and its id leads there', async () => {
	const { registry, owner, become } = setup('owned-elsewhere');
	const waiting = (await registry.recordOnce(example()))!;
	const pinned = (await registry.recordOnce(example({ inputs: { pinned: true } })))!;
	const fresh = (await registry.recordOnce(example({ inputs: { fresh: true } })))!;
	const asked = await registry.record(example());
	await registry.setPin(pinned.id, { label: 'Mine' });
	expect([waiting, pinned, fresh, asked].map((r) => r.stored)).toEqual([false, false, false, false]);
	const known = (await owner.recordOnce(example()))!;
	const knownToo = (await owner.recordOnce(example({ inputs: { pinned: true } })))!;

	become('ready');
	await vi.waitFor(async () => expect((await registry.list()).runs.every((r) => r.stored)).toBe(true), WAIT);
	// `record` always writes, and a pin is never lost.
	expect((await registry.list()).runs.map((r) => r.id).sort()).toEqual([known.id, knownToo.id, pinned.id, fresh.id, asked.id].sort());
	expect(await registry.get(waiting.id)).toEqual(known);
	// A page that still has the old id pins and removes the record that there is.
	await registry.setPin(waiting.id, { label: 'Kept' });
	expect((await owner.get(known.id))!.pin!.label).toBe('Kept');
	await registry.remove(waiting.id);
	expect(await owner.get(known.id)).toBeNull();
});

test('a run asked to be recorded once twice at the same moment is recorded once', async () => {
	const { registry } = setup();
	const [first, second] = await Promise.all([registry.recordOnce(example()), registry.recordOnce(example())]);
	expect(second!.id).toBe(first!.id);
	expect((await registry.list()).runs).toHaveLength(1);
});

test('the revision goes up when the store is lost or comes back, also for a tab that has recorded nothing', () => {
	const { registry, become } = setup('owned-elsewhere');
	const at = registry.revision.get();
	become('owned-elsewhere');
	expect(registry.revision.get()).toBe(at);
	become('ready');
	expect(registry.revision.get()).toBe(at + 1);
	become('owned-elsewhere');
	expect(registry.revision.get()).toBe(at + 2);
});

test('the files that a run read of a pack belong to that run, not to the pack', async () => {
	const { registry } = setup();
	const pack = { name: 'emissions-history', sha256: 'cc' };
	const some = await registry.record(example({ packs: [{ ...pack, files: ['global.csv'] }] }));
	const all = await registry.record(example({ packs: [pack] }));
	expect((await registry.get(some.id))!.packs).toEqual([{ ...pack, files: ['global.csv'] }]);
	expect((await registry.get(all.id))!.packs).toEqual([pack]);
	expect(all.inputsHash).toBe(some.inputsHash);
});
