// The coordinator: one object on the page thread that knows every store, which
// worker hosts it, and how to bring it back.
//
// Relate has no cross-database query, so this is the federation layer. Stores
// share stable keys and nothing else; `transfer` reads rows in one store and
// writes them into another. Everything the engine does happens in workers.

import { durableStoreExists, opfsName, removeDurableFiles } from './durable-files';
import { claimStore, type Claim } from './locks';
import { STANDING_WORKER_BYTES } from './memory';
import { ident } from './pack';
import {
	RuntimeError,
	type EngineOptions,
	type OpName,
	type OpenSpec,
	type Ops,
	type FetchSource,
	type Params,
	type QueryResult,
	type Statement,
	type StoreStats,
	type WriteResult
} from './protocol';
import { WorkerLink } from './rpc';
import type {
	ConstellationOptions,
	ConstellationState,
	LogEntry,
	StoreInfo,
	StoreSource,
	StoreSpec,
	StoreStatus,
	TransferReport,
	TransferRequest,
	WorkerInfo
} from './types';

const MIB = 1024 * 1024;
/** Handle limit for user and model queries, from the multi-store spike. */
export const INTERACTIVE_EXPRESSION_BYTES = 16 * MIB;
const LONG_CALL_MS = 10 * 60_000;
const SEED_BATCH = 5_000;
// With the interactive limit, the old 50,000-row page exceeded the cap
// in the multi-store spike. Keep the full graph, read in smaller pages.
const COPY_PAGE = 10_000;
const MAX_CRASHES_PER_MINUTE = 3;

// OPFS on Chromium 153 (docs/spikes/02-multi-store.md): after a worker kill,
// checkpointing saved 1.31, 6.25 and 24 MiB on reopen at 3,000, 10,000 and
// 30,000 elements. Even the smallest checkpoint took 198 ms at the median.
const CHECKPOINT_ELEMENTS = 10_000;
function changedElements({ stats }: WriteResult): number {
	return (stats.nodes_created ?? 0) + (stats.nodes_deleted ?? 0) + (stats.relationships_created ?? 0) + (stats.relationships_deleted ?? 0);
}

function mustKeep(s: StoreInfo): boolean {
	return s.kind === 'memory' || s.source?.type === 'fork' || (s.kind !== 'opfs' && !s.source);
}

interface WorkerSlot {
	waitingForStoreClose?: boolean;
	/** A place in every current store queue, also observed by new stores. */
	recycling?: Promise<void>;
	info: WorkerInfo;
	link: WorkerLink | null;
	ready: Promise<void>;
	/** When it crashed in the last minute. Restarts somebody asked for do not count. */
	crashTimes: number[];
	/** The replacement in progress. */
	recovery: Promise<void> | null;
	/** The engine could not be started in it: the next store to need it tries again. */
	startFailed: boolean;
}

export class Constellation {
	private readonly specs = new Map<string, StoreSpec>();
	private readonly stores = new Map<string, StoreInfo>();
	private readonly workers = new Map<string, WorkerSlot>();
	private readonly claims = new Map<string, Claim>();
	/** Present while this tab may have the store open; aborted when it has to be closed. */
	private readonly permits = new Map<string, AbortController>();
	/**
	 * What is under way on each store, as two promises that never reject: the last
	 * task that had it to itself, and every task so far. A transaction spans
	 * several calls, so nothing may run between them.
	 */
	private readonly chains = new Map<string, { alone: Promise<unknown>; all: Promise<unknown> }>();
	/** The last epoch of every name ever used, so that a store made again does not repeat one. */
	private readonly epochs = new Map<string, number>();
	private readonly listeners = new Set<(state: ConstellationState) => void>();
	private readonly log: LogEntry[] = [];
	private readonly callTimeoutMs: number;
	private readonly statementTimeoutMs: number;
	private readonly fetchTimeoutMs: number;
	private readonly memoryBudgetBytes: number;
	private readonly scenarioWorkers: string[];
	private readonly engineOptions: EngineOptions;
	private engine: Promise<WebAssembly.Module> | null = null;
	private engineCompileMs: number | null = null;
	private notifyQueued = false;
	private disposed = false;
	private forks = 0;

	constructor(private readonly options: ConstellationOptions) {
		this.callTimeoutMs = options.callTimeoutMs ?? 60_000;
		this.statementTimeoutMs = options.statementTimeoutMs ?? Math.min(30_000, this.callTimeoutMs / 2);
		if (this.statementTimeoutMs >= this.callTimeoutMs) {
			throw new RangeError('statementTimeoutMs must be below callTimeoutMs, or a slow statement gets its worker killed');
		}
		this.fetchTimeoutMs = options.fetchTimeoutMs ?? 120_000;
		this.memoryBudgetBytes = options.memoryBudgetBytes ?? 1024 * MIB;
		this.scenarioWorkers = options.scenarioWorkers ?? ['scenarios'];
		this.engineOptions = { expressionMemoryLimit: 64 * MIB, ...options.engineOptions };
	}

	// ---- observation ---------------------------------------------------------

	get expressionMemoryLimit(): number | undefined {
		return this.engineOptions.expressionMemoryLimit;
	}

	snapshot(): ConstellationState {
		return {
			stores: [...this.stores.values()].map((store) => ({ ...store })),
			workers: [...this.workers.values()].map((slot) => ({ ...slot.info })),
			log: [...this.log],
			engineCompileMs: this.engineCompileMs
		};
	}

	subscribe(listener: (state: ConstellationState) => void): () => void {
		this.listeners.add(listener);
		listener(this.snapshot());
		return () => this.listeners.delete(listener);
	}

	/**
	 * A version stamp for results derived from these stores: it changes whenever
	 * any of them commits, is reopened, or is removed and made again. Compare for
	 * equality, not order.
	 */
	version(...stores: string[]): string {
		return stores.map((name) => `${name}@${this.stores.get(name)?.epoch ?? 0}:${this.stores.get(name)?.bookmark ?? '-'}`).join('|');
	}

	// ---- lifecycle -----------------------------------------------------------

	/** Open every configured store. Resolves when each is ready, failed or owned elsewhere. */
	async boot(): Promise<void> {
		await Promise.all(this.options.stores.map((spec) => this.addStore(spec)));
	}

	/** Whether a store is registered here, whatever its status. */
	has(store: string): boolean {
		return this.specs.has(store);
	}

	/** Register a store and open it. Never rejects: failures land in the store's status. */
	async addStore(spec: StoreSpec): Promise<StoreInfo> {
		if (spec.memoryBudgetBytes !== undefined && (!Number.isSafeInteger(spec.memoryBudgetBytes) || spec.memoryBudgetBytes <= 0))
			throw new RangeError('The memory budget must be a positive whole number of bytes');
		if (this.specs.has(spec.name)) throw new RuntimeError('unavailable', `store "${spec.name}" already exists`);
		this.specs.set(spec.name, spec);
		const info: StoreInfo = {
			...spec,
			status: 'opening',
			detail: '',
			nodes: null,
			relationships: null,
			bookmark: null,
			epoch: this.epochs.get(spec.name) ?? 0,
			openMs: null,
			seed: null
		};
		this.stores.set(spec.name, info);
		const worker = this.workers.get(spec.worker);
		if (worker) this.updateBudget(worker);
		this.notify();

		if (spec.kind !== 'opfs') {
			this.permits.set(spec.name, new AbortController());
			await this.openStore(info, 'initial');
			return info;
		}
		// A look for a missing store must leave the name free for its first writer.
		// Check again in openHeld: an owner can delete it while we wait our turn.
		if (spec.create === 'never') {
			let exists: boolean;
			try {
				exists = await durableStoreExists(spec.name);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				this.set(info, 'failed', message);
				this.say('error', `${spec.name}: ${message}`);
				return info;
			}
			if (this.disposed || this.stores.get(spec.name) !== info || info.status === 'closed') return info;
			if (!exists) {
				this.set(info, 'absent', 'It does not exist in this browser.');
				await this.forget(info);
				return info;
			}
		}
		// A durable store is opened only while this tab holds its name.
		await new Promise<void>((settled) => {
			const claim = claimStore(spec.name, {
				onGranted: () => {
					this.permits.set(spec.name, new AbortController());
					void this.openStore(info, 'initial').then(settled);
				},
				onHeld: () => {
					if (info.create === 'now') info.create = 'never';
					this.set(info, 'owned-elsewhere', 'Open in another tab. Close it there, or take it over here.');
					settled();
				},
				onHandover: async () => {
					await this.closeStore(info, 'owned-elsewhere', 'Handed over to another tab.');
					this.say('warn', `${info.name}: handed over to another tab`);
				}
			});
			this.claims.set(spec.name, claim);
		});
		return info;
	}

	/** Finish a local release and return any replacement opened under the same name. */
	async waitForRelease(info: StoreInfo): Promise<StoreInfo | undefined> {
		// When a queued tab finds no files, openHeld frees the name before its task ends.
		if (info.status === 'absent' && this.stores.get(info.name) === info) await this.chains.get(info.name)?.alone;
		return this.stores.get(info.name);
	}

	/** Ask the tab that owns a durable store to hand it to this one. */
	takeOver(store: string): void {
		this.claims.get(store)?.requestHandover();
	}

	/** Close a store and forget it. An OPFS store keeps its data on disk. */
	async removeStore(store: string): Promise<void> {
		const info = this.info(store);
		await this.closeStore(info, 'closed', '');
		await this.forget(info);
	}

	/**
	 * Give back a heavy worker's linear memory after removing its last store.
	 * A new visit may already have registered another store there. Leave it alone.
	 */
	async releaseWorker(workerId: string): Promise<void> {
		const slot = this.workers.get(workerId);
		if (!slot || [...this.stores.values()].some((store) => store.worker === workerId)) return;
		slot.link?.dispose();
		slot.link = null;
		this.workers.delete(workerId);
		this.notify();
	}

	/**
	 * Delete a durable store: close it, remove its files, free its name and forget
	 * it. Work already queued on it finishes first. Rejects, and deletes nothing,
	 * if another tab owns it. If the files cannot be removed it rejects too; the
	 * store is then closed and can be added again.
	 */
	async deleteStore(store: string): Promise<void> {
		const info = this.info(store);
		if (info.kind !== 'opfs') throw new RuntimeError('unavailable', `store "${store}" has no files to delete`);
		const claim = this.claims.get(store);
		const refuse = () => {
			throw new RuntimeError('unavailable', `store "${store}" was not deleted, because another tab owns it: ${info.detail}`);
		};
		if (!claim?.owned || info.status === 'owned-elsewhere') refuse();
		const release = this.prepareRelease(info);
		// A tab that asks for the store meanwhile gets it after this task, without its files.
		await this.hold([], [store], async () => {
			// It was handed over before its turn came.
			if (info.status === 'owned-elsewhere') refuse();
			release();
			await this.call(store, 'close', { store }, undefined, true).catch(() => {});
			this.set(info, 'closed', '');
			try {
				await removeDurableFiles(store);
				forgetMark(store);
				this.say('info', `${store}: deleted`);
			} finally {
				await this.forget(info);
			}
		});
	}

	/** Free a closed store's name, here and for other tabs. */
	private async forget(info: StoreInfo): Promise<void> {
		const claim = this.claims.get(info.name);
		// Until the lock is free, adding the store again would find it taken.
		await claim?.release();
		if (this.stores.get(info.name) !== info) return;
		this.permits.delete(info.name);
		this.claims.delete(info.name);
		this.specs.delete(info.name);
		this.stores.delete(info.name);
		const worker = this.workers.get(info.worker);
		if (worker) {
			this.updateBudget(worker);
			if (worker.waitingForStoreClose && ![...this.stores.values()].some((s) =>
				s.worker === info.worker && s.status === 'ready' && mustKeep(s))) {
				worker.waitingForStoreClose = false;
				if (worker.info.wasmBytes > worker.info.memoryBudgetBytes) this.overBudget(worker);
			}
		}
		this.notify();
	}

	/** Stop every worker and release every claim. */
	dispose(): void {
		this.disposed = true;
		for (const permit of this.permits.values()) permit.abort();
		for (const claim of this.claims.values()) void claim.release();
		for (const slot of this.workers.values()) slot.link?.dispose();
		this.listeners.clear();
	}

	// ---- queries -------------------------------------------------------------

	/**
	 * Shortest car journeys between junction keys, in metres. Only a valid but
	 * disconnected pair returns null. The router snapshots a read-only store
	 * on first use and lives until its handle closes or the worker is replaced.
	 */
	async routeDistances(store: string, pairs: Ops['routeDistances']['args']['pairs'], spatialWasmUrl: string): Promise<(number | null)[]> {
		this.assertReady(store);
		const url = new URL(spatialWasmUrl, globalThis.location.href);
		if (url.origin !== new URL(globalThis.location.href).origin || !/^https?:$/.test(url.protocol)) {
			throw new RuntimeError('unavailable', 'The spatial module must be served from the app’s origin.');
		}
		const args = { store, pairs, spatialWasmUrl: url.href, fetchTimeoutMs: this.fetchTimeoutMs };
		return this.hold([store], [], () => this.call(store, 'routeDistances', args, LONG_CALL_MS));
	}

	/**
	 * A read. The engine itself refuses a statement that would write. With
	 * `bigint`, integers a `number` cannot hold exactly come back as `bigint`;
	 * without it they are rounded. `timeoutMs` bounds the statement.
	 */
	async query(
		store: string,
		cypher: string,
		params?: Params,
		{ bigint, timeoutMs }: { bigint?: boolean; timeoutMs?: number } = {}
	): Promise<QueryResult> {
		this.assertReady(store);
		// The engine ends a slow statement; the watchdog must not get there first.
		const watchdog = Math.max(this.callTimeoutMs, (timeoutMs ?? 0) + this.callTimeoutMs - this.statementTimeoutMs);
		return this.hold([store], [], () => this.call(store, 'query', { store, cypher, params, readOnly: true, bigint, timeoutMs }, watchdog));
	}

	/**
	 * Several writes as one transaction: all of them, or none if one fails or the
	 * worker stops. Resolves with the last statement's rows and the summed counters.
	 */
	async transaction(store: string, statements: Statement[]): Promise<WriteResult> {
		this.assertWritable(store);
		this.assertReady(store);
		return this.hold([], [store], async () => {
			// Each statement has its own time limit.
			const timeoutMs = this.callTimeoutMs + this.statementTimeoutMs * Math.max(0, statements.length - 1);
			const result = await this.call(store, 'write', { store, statements, tx: true }, timeoutMs);
			await this.committed(store, result.bookmark, changedElements(result));
			return result;
		});
	}

	/** A write, committed as one transaction. Records the store's new bookmark. `bigint` as for `query`. */
	async execute(store: string, cypher: string, params?: Params, { bigint }: { bigint?: boolean } = {}): Promise<WriteResult> {
		this.assertWritable(store);
		this.assertReady(store);
		return this.hold([], [store], async () => {
			const result = await this.call(store, 'write', { store, statements: [{ cypher, params }], tx: true, bigint });
			await this.committed(store, result.bookmark, changedElements(result));
			return result;
		});
	}

	/**
	 * Read here, write there. Rows from `from` are bound as `$rows` to a write in
	 * `to`, in bounded chunks inside one transaction, so the target either gets
	 * every row or none. The two stores share keys; that is the only join.
	 *
	 * If the target worker dies, traps or times out after the commit is sent but
	 * before it is confirmed, the RuntimeError has kind `outcome-unknown`. The
	 * rows may already be in the target. Check before retrying or use a write
	 * that can be repeated safely, such as MERGE on a unique key.
	 *
	 * Both stores are held throughout, so the rows are one state of the source
	 * however many pages they take. The source can still be read meanwhile, until a
	 * write to it is waiting: what is asked after that write waits behind it.
	 *
	 * Numbers, strings, booleans and lists and maps of them arrive unchanged, and a
	 * node or relationship as the map a query returns for it. A NaN, an infinity, a
	 * temporal, a UUID, a point or a vector has no form that survives the crossing,
	 * and the transfer is refused.
	 */
	async transfer(request: TransferRequest): Promise<TransferReport> {
		const { from, to, pageSize, chunkSize = SEED_BATCH } = request;
		this.assertWritable(to);
		if (from === to) {
			throw new RuntimeError('unavailable', 'transfer needs two different stores; use execute within one');
		}
		for (const [name, size] of Object.entries({ chunkSize, pageSize })) {
			if (size !== undefined && !(Number.isSafeInteger(size) && size > 0)) throw new RangeError(`${name} must be a positive integer, not ${size}`);
		}
		this.assertReady(from);
		this.assertReady(to);
		const report: TransferReport = { rows: 0, chunks: 0, readMs: 0, writeMs: 0, bookmark: null };

		return this.hold([from], [to], async () => {
			// The transaction lives in this worker. If the worker is replaced, every
			// later call on its link fails, and none can reach the store reopened in
			// the next one, where each chunk would commit by itself.
			const link = this.link(to);
			let changed = 0;
			await link.call('begin', { store: to }, this.callTimeoutMs);
			try {
				for (let skip = 0; ; skip += pageSize!) {
					const params = pageSize ? { ...request.params, skip, limit: pageSize } : request.params;
					let mark = performance.now();
					const page = await this.export(from, request.read, params, chunkSize);
					report.readMs += performance.now() - mark;
					mark = performance.now();
					for (const rowsJson of page.chunks) {
						const result = await link.call('write', { store: to, statements: [{ cypher: request.write, rowsJson }], tx: false }, this.callTimeoutMs);
						changed += changedElements(result);
						report.chunks += 1;
					}
					report.rows += page.rows;
					report.writeMs += performance.now() - mark;
					if (!pageSize || page.rows < pageSize) break;
				}
				report.bookmark = (await link.call('commit', { store: to }, this.callTimeoutMs)).bookmark;
			} catch (err) {
				// Roll back on the original worker if it is still alive. A dead worker
				// may already have committed, in which case the link reports uncertainty.
				await link.call('rollback', { store: to }, this.callTimeoutMs).catch(() => {});
				throw err;
			}
			await this.committed(to, report.bookmark, changed);
			// The rows are in. Whether they can be counted does not change that.
			await this.readStats(to).catch(() => {});
			return report;
		});
	}

	/**
	 * Copy a store into a new in-memory scenario store by dump and load. Every
	 * node that has a relationship must carry a label and a `key`. The source is
	 * held until the copy is done, as in `transfer`. Values cross as in `transfer`: the fork fails
	 * if one cannot be carried unchanged, or if anything is missing at the end.
	 */
	async fork(from: string, name?: string): Promise<StoreInfo> {
		this.forks += 1;
		const worker = this.scenarioWorkers[(this.forks - 1) % this.scenarioWorkers.length]!;
		const spec: StoreSpec = { name: name ?? `scenario-${this.forks}`, kind: 'memory', worker, source: { type: 'fork', from } };
		const info = await this.addStore(spec);
		if (info.status !== 'ready') throw new RuntimeError('unavailable', `${spec.name}: ${info.detail}`);
		return info;
	}

	async stats(store: string): Promise<{ nodes: number; relationships: number }> {
		this.assertReady(store);
		await this.hold([store], [], () => this.readStats(store));
		const info = this.info(store);
		return { nodes: info.nodes ?? 0, relationships: info.relationships ?? 0 };
	}

	/** Refresh the counts of every open store and the memory figure of every worker. */
	async refresh(): Promise<void> {
		const open = [...this.stores.values()].filter((store) => store.status === 'ready');
		await Promise.all(open.map((store) => this.stats(store.name).catch(() => {})));
	}

	// ---- failure handling ----------------------------------------------------

	/**
	 * Replace a worker and reopen its stores. Also the way to give its memory
	 * back, and to try again after it was given up on. Rejects if no worker came
	 * up; how each store fared is in its status.
	 */
	async restartWorker(workerId: string, reason = 'restarted on request'): Promise<void> {
		const slot = this.workers.get(workerId);
		if (!slot) throw new RuntimeError('unavailable', `no worker "${workerId}"`);
		await this.recover(slot, new RuntimeError('worker-died', reason), true);
		if (slot.info.status !== 'ready') {
			throw new RuntimeError('worker-died', `worker "${workerId}" could not be restarted: ${slot.info.lastFailure ?? 'unknown'}`);
		}
	}

	/**
	 * Failure injection, for the recovery test and the "kill a worker" button.
	 * Resolves when the failure has been dealt with: look at the worker's status,
	 * because one that keeps failing is not replaced.
	 */
	async injectFailure(workerId: string, action: Ops['debug']['args']['action'], timeoutMs?: number): Promise<void> {
		const slot = this.workers.get(workerId);
		if (!slot?.link) throw new RuntimeError('unavailable', `no worker "${workerId}"`);
		const recovered = this.nextRecovery(workerId);
		// The call itself may resolve (crash), reject (trap) or never answer (hang).
		slot.link.call('debug', { action }, timeoutMs ?? this.callTimeoutMs).catch(() => {});
		await recovered;
	}

	private nextRecovery(workerId: string): Promise<void> {
		const slot = this.workers.get(workerId)!;
		const before = slot.info.restarts;
		return new Promise((resolve) => {
			const stop = this.subscribe((state) => {
				const worker = state.workers.find((w) => w.id === workerId);
				if (this.workers.get(workerId) !== slot || (worker && worker.restarts > before && worker.status !== 'restarting')) {
					queueMicrotask(() => stop());
					resolve();
				}
			});
		});
	}

	/** Replace a worker, unless that is already happening: then wait for it. */
	private recover(slot: WorkerSlot, error: RuntimeError, requested: boolean, held?: StoreInfo[]): Promise<void> {
		slot.recovery ??= this.replace(slot, error, requested, held).finally(() => (slot.recovery = null));
		return slot.recovery;
	}

	/** A worker failed by itself. */
	private died(slot: WorkerSlot, link: WorkerLink, error: RuntimeError): void {
		if (slot.link !== link) return;
		if (!slot.recovery) return void this.recover(slot, error, false);
		// The replacement died while its stores were reopening. The recovery in
		// flight sees its calls fail; do not start a second one on top.
		slot.link = null;
		slot.info.status = 'failed';
		slot.info.lastFailure = error.message;
		this.say('error', `worker "${slot.info.id}" failed again while recovering: ${error.message}`);
	}

	private async replace(slot: WorkerSlot, error: RuntimeError, requested: boolean, held?: StoreInfo[]): Promise<void> {
		const id = slot.info.id;
		slot.info.status = 'restarting';
		if (!requested) slot.info.lastFailure = error.message;
		slot.link?.dispose(error.message);
		slot.link = null;
		const mine = held ?? [...this.stores.values()].filter((store) => store.worker === id && !['absent', 'closed', 'owned-elsewhere', 'lost'].includes(store.status));
		// A planned recycle holds the queues. Keep accepting work behind it.
		if (!held) for (const store of mine) this.set(store, 'failed', `Worker "${id}" ${requested ? 'stopped' : 'failed'}: ${error.message}`);
		if (requested) this.say('info', `worker "${id}": ${error.message}. Replacing it.`);
		else {
			this.say('error', `worker "${id}" failed (${error.kind}): ${error.message}. Replacing it.`);
			const minuteAgo = Date.now() - 60_000;
			slot.crashTimes = slot.crashTimes.filter((at) => at > minuteAgo);
			if (slot.crashTimes.length >= MAX_CRASHES_PER_MINUTE) {
				slot.info.status = 'failed';
				slot.info.restarts += 1;
				this.say('error', `worker "${id}" keeps failing; giving up. Restart it to try again.`);
				return;
			}
			slot.crashTimes.push(Date.now());
		}

		slot.ready = this.start(slot);
		const started = await slot.ready.then(
			() => true,
			() => false
		);
		// A page can remove the last store and release this worker while its
		// replacement boots. A later visit may even reuse both names.
		if (this.workers.get(id) !== slot) return;
		if (started) await Promise.all(mine.filter((store) => this.stores.get(store.name) === store).map((store) => {
			if (!held) return this.openStore(store, 'recovery');
			const permit = this.permits.get(store.name)?.signal;
			if (permit) return this.openHeld(store, 'memory', permit);
		}));
		if (held && (!started || !slot.link)) {
			for (const store of held) this.set(store, 'failed', slot.info.lastFailure ?? 'Could not restart the store worker.');
		}
		slot.info.restarts += 1;
		if (!started) {
			slot.info.status = 'failed';
			this.say('error', `worker "${id}" could not be replaced: ${slot.info.lastFailure}`);
		} else if (slot.info.status === 'restarting') {
			slot.info.status = 'ready';
			this.say('info', `worker "${id}" replaced; ${mine.length} store(s) handled.`);
		}
		this.notify();
	}

	// ---- internals -----------------------------------------------------------

	private slot(workerId: string): WorkerSlot {
		let slot = this.workers.get(workerId);
		if (!slot) {
			slot = {
				info: {
					id: workerId, status: 'starting', wasmBytes: 0, restarts: 0, initMs: null, lastFailure: null,
					memoryBudgetBytes: this.budget(workerId), lastMemoryReplacement: null, replacementMs: null
				},
				link: null,
				ready: Promise.resolve(),
				crashTimes: [],
				recovery: null,
				startFailed: false
			};
			this.workers.set(workerId, slot);
			slot.ready = this.start(slot);
		} else if (slot.startFailed && !slot.recovery) {
			slot.link?.dispose();
			slot.info.status = 'starting';
			slot.ready = this.start(slot);
		}
		return slot;
	}

	private start(slot: WorkerSlot): Promise<void> {
		// Compile once, instantiate per worker: a replacement worker skips the
		// download and the compile, which is most of a cold start.
		if (!this.engine) {
			const began = performance.now();
			const engine = compileEngine(this.options.wasmUrl);
			this.engine = engine;
			engine.then(
				() => (this.engineCompileMs = performance.now() - began),
				// A failed download is not kept: the next start tries again.
				() => this.engine === engine && (this.engine = null)
			);
		}
		slot.startFailed = false;
		const link: WorkerLink = new WorkerLink(this.options.spawn(slot.info.id), {
			onDead: (error) => this.died(slot, link, error),
			onMemory: (bytes) => this.memory(slot, bytes)
		});
		slot.link = link;
		const ready = this.engine
			.then((module) => link.call('boot', { module }, this.callTimeoutMs))
			.then(({ initMs }) => {
				slot.info.initMs = initMs;
				if (slot.info.status === 'starting') slot.info.status = 'ready';
				this.notify();
			});
		// Stores waiting on `ready` report the failure; nothing else needs to.
		ready.catch((err: unknown) => {
			if (slot.link !== link) return;
			slot.startFailed = true;
			if (slot.info.status === 'starting') slot.info.status = 'failed';
			slot.info.lastFailure = err instanceof Error ? err.message : String(err);
			this.notify();
		});
		return ready;
	}

	private budget(id: string): number {
		const limits = [...this.specs.values()].flatMap((s) => s.worker === id && s.memoryBudgetBytes ? [s.memoryBudgetBytes] : []);
		return limits.length ? Math.min(...limits) : this.memoryBudgetBytes;
	}

	private updateBudget(slot: WorkerSlot): void {
		const info = slot.info;
		const wasUnder = info.wasmBytes <= info.memoryBudgetBytes;
		info.memoryBudgetBytes = this.budget(info.id);
		if (wasUnder && info.wasmBytes > info.memoryBudgetBytes) this.overBudget(slot);
	}

	private memory(slot: WorkerSlot, bytes: number): void {
		const info = slot.info;
		if (bytes === info.wasmBytes) return;
		const wasUnder = info.wasmBytes <= info.memoryBudgetBytes;
		info.wasmBytes = bytes;
		if (wasUnder && bytes > info.memoryBudgetBytes) this.overBudget(slot);
		this.notify();
	}

	private overBudget(slot: WorkerSlot): void {
		const { id } = slot.info;
		if (this.disposed || slot.recycling) return;
		const message = `worker "${id}" is over its memory budget`;
		if (slot.recovery || (id !== 'reference' && id !== 'workspace')) {
			this.say('warn', message + '. No automatic replacement.');
			return;
		}
		const link = slot.link;
		const stores = [...this.stores.values()].filter((store) => store.worker === id);
		// Reserve all stores in one turn. No store lock may be acquired inside
		// this task, including while reopening a shared reference worker.
		slot.recycling = this.hold([], stores.map((s) => s.name), async () => {
			if (this.disposed || !link || link !== slot.link || slot.recovery || slot.info.wasmBytes <= slot.info.memoryBudgetBytes) return;
			const mine = stores.filter((s) => this.stores.get(s.name) === s && s.status === 'ready');
			slot.waitingForStoreClose = mine.some(mustKeep);
			if (slot.waitingForStoreClose) {
				this.say('warn', message + '. Keeping the worker to preserve in-memory data.');
				return;
			}
			const start = performance.now();
			// Keep ownership of the names while free() checkpoints and releases
			// the files. Another tab may have requested handover in the meantime.
			const closed: StoreInfo[] = [];
			for (const store of mine) {
				if (store.kind !== 'opfs') continue;
				try {
					await link.call('close', { store: store.name }, this.callTimeoutMs);
					closed.push(store);
				} catch {
					// A dead worker has its own recovery queued. If still alive,
					// reopen the handles we did close before releasing the queues.
					if (link !== slot.link || this.disposed) return;
					this.set(store, 'failed', 'The durable store could not be closed safely.');
					for (const previous of closed) {
						const permit = this.permits.get(previous.name);
						if (permit) await this.openHeld(previous, 'memory', permit.signal);
					}
					this.say('error', `${store.name}: close failed. Cancelled the memory restart.`);
					return;
				}
			}
			if (link !== slot.link || this.disposed) return;
			await this.recover(slot, new RuntimeError('worker-died', message), true, mine);
			if (slot.info.status !== 'ready') return;
			slot.info.lastMemoryReplacement = Date.now();
			slot.info.replacementMs = performance.now() - start;
			// Linear memory cannot shrink until the next restart. Crossing from
			// below (not staying above) is the only trigger for another recycle.
			if (slot.info.wasmBytes > slot.info.memoryBudgetBytes)
				this.say('warn', message + ' even after reopening. No further replacement while over budget.');
			this.notify();
		}).catch(() => {
			if (!slot.link) {
				slot.info.status = 'failed';
				for (const store of stores) if (store.status === 'ready') this.set(store, 'failed', 'Worker restart failed.');
			}
			this.say('error', `Could not replace worker "${id}" for memory.`);
		}).finally(() => { slot.recycling = undefined; });
	}

	/** Open a store, when whatever is using it, or the store it copies, has finished. Never rejects. */
	private openStore(info: StoreInfo, why: 'initial' | 'recovery'): Promise<void> {
		const permit = this.permits.get(info.name)?.signal;
		if (!permit) return Promise.resolve();
		const read = info.source?.type === 'fork' && why === 'initial' ? [info.source.from] : [];
		return this.hold(read, [info.name], () => this.openHeld(info, why, permit));
	}

	private async openHeld(info: StoreInfo, why: 'initial' | 'recovery' | 'memory', permit: AbortSignal): Promise<void> {
		const { name, source, create } = info;
		// It may have been handed over, or given back and opened, in the meantime.
		if (permit.aborted || (why === 'recovery' && info.status !== 'failed')) return;
		try {
			if (create === 'now') info.create = 'never';
			if (create === 'never' && info.kind === 'opfs' && !(await durableStoreExists(name))) {
				if (permit.aborted) return;
				this.set(info, 'absent', 'It does not exist in this browser.');
				await this.forget(info);
				return;
			}
			if (why === 'recovery' && source?.type === 'fork') {
				// Its edits existed only in the dead worker's memory.
				this.set(info, 'lost', 'In-memory fork lost with its worker. Fork again to start over.');
				return;
			}
			if (why === 'recovery' && !source && info.kind !== 'opfs' && info.openMs !== null) {
				this.set(info, 'lost', 'In-memory store lost with its worker. Its contents had no other source.');
				return;
			}
			if (why !== 'memory') this.set(info, 'opening', '');
			info.epoch += 1;
			this.epochs.set(name, info.epoch);
			info.bookmark = null;
			// The engine may still be downloading: a store asked for by another tab does not wait for that.
			await unlessAborted(this.slot(info.worker).ready, permit);
			if (source?.type === 'bundle') {
				if (!source.sha256) throw new RuntimeError('host', `the bundle ${source.url} has no sha256 to check it against`);
				await this.fetch(name, { type: 'bundle', url: absolute(source.url), sha256: source.sha256 }, permit);
				info.placeholder = source.placeholder === true;
			}
			info.openMs = (await this.openHandle(info, permit)).openMs;
			permit.throwIfAborted();

			if (source?.type === 'pack') {
				// A user may have intentionally emptied a durable store. Its files
				// are authoritative after we release a live handle for memory.
				if (info.kind !== 'opfs' || (why !== 'memory' && await this.isEmpty(name))) {
					if (why !== 'memory') this.set(info, 'seeding', '');
					info.placeholder = (await this.fetch(name, { type: 'pack', manifestUrl: absolute(source.url) }, permit)).placeholder;
					// Before the rows: if they are there, so is their mark.
					if (info.kind === 'opfs') rememberMark(name, info.placeholder);
					info.seed = await this.call(name, 'seed', { store: name, batch: SEED_BATCH }, LONG_CALL_MS, true);
					await this.committed(name, info.seed.bookmark, info.seed.nodes + info.seed.relationships, true);
				} else {
					// Filled earlier. Today's manifest may describe other contents, and may be out of reach.
					info.placeholder = recallMark(name);
				}
			} else if (source?.type === 'fork') {
				this.set(info, 'seeding', `copying ${source.from}`);
				info.placeholder = this.info(source.from).placeholder;
				await this.copyGraph(source.from, name);
			}
			const stats = await this.readStats(name, true);
			permit.throwIfAborted();
			const how = info.kind === 'opfs' ? 'reopened from disk' : source?.type === 'bundle' ? 'reopened from its bundle' : 'seeded again';
			const detail = why === 'initial' ? '' : `Recovered: ${how}.`;
			this.set(info, 'ready', detail);
			this.say('info', `${name}: ready (${stats.nodes} nodes, ${stats.relationships} relationships)${detail ? `. ${detail}` : ''}`);
		} catch (err) {
			// Whoever aborted is waiting to close the handle, and says what became of the store.
			if (permit.aborted) return;
			await this.call(name, 'close', { store: name }, undefined, true).catch(() => {});
			const message = err instanceof Error ? err.message : String(err);
			this.set(info, 'failed', message);
			this.say('error', `${name}: ${message}`);
		}
	}

	private async openHandle(info: StoreInfo, permit: AbortSignal): Promise<{ openMs: number }> {
		const args = {
			store: info.name,
			spec: openSpec(info),
			reference: info.kind === 'bundle-readonly',
			statementTimeoutMs: this.statementTimeoutMs,
			engineOptions: this.engineOptions
		};
		// A replaced worker's OPFS handles are released a moment after it stops.
		for (let attempt = 0; ; attempt += 1) {
			try {
				return await this.call(info.name, 'open', args, LONG_CALL_MS, true);
			} catch (err) {
				const locked = err instanceof RuntimeError && err.kind === 'host' && /lock|NoModificationAllowed/i.test(err.message);
				if (!locked || attempt >= 5) throw err;
				await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
				permit.throwIfAborted();
			}
		}
	}

	/** Download what a store opens from, for as long as it is wanted. */
	private async fetch(store: string, source: FetchSource, permit: AbortSignal): Promise<{ placeholder: boolean }> {
		permit.throwIfAborted();
		return unlessAborted(this.call(store, 'fetch', { store, source, timeoutMs: this.fetchTimeoutMs }, LONG_CALL_MS, true), permit);
	}

	/**
	 * Close a store for good, or until this tab owns it again. Work already queued
	 * on it finishes first, except an opening, which is abandoned at its next step,
	 * or at once if it is waiting for a download.
	 */
	private prepareRelease(info: StoreInfo): () => void {
		const permit = this.permits.get(info.name);
		const release = () => {
			if (permit && this.permits.get(info.name) === permit) {
				permit.abort();
				this.permits.delete(info.name);
			}
		};
		// Cancel initial loads now. While recycling, an existing store has
		// promised earlier readers and writers an open handle until close gets
		// its turn. The tab still owns the Web Lock for the whole queue.
		if (info.status !== 'ready' || !this.workers.get(info.worker)?.recycling) release();
		return release;
	}

	private async closeStore(info: StoreInfo, status: StoreStatus, detail: string): Promise<void> {
		const release = this.prepareRelease(info);
		if (info.status === 'opening' || info.status === 'seeding') this.set(info, status, detail);
		await this.hold([], [info.name], async () => {
			release();
			// Without a worker there is no handle either.
			await this.call(info.name, 'close', { store: info.name }, undefined, true).catch(() => {});
			this.set(info, status, detail);
		});
	}

	private async isEmpty(store: string): Promise<boolean> {
		const args = { store, cypher: 'MATCH (n) RETURN n LIMIT 1', readOnly: true };
		return (await this.call(store, 'query', args, undefined, true)).rows.length === 0;
	}

	/**
	 * Dump `from` and load it into the empty store `to`, one label list and one
	 * relationship pattern at a time. Relationships find their endpoints by the
	 * first label and `key`.
	 */
	private async copyGraph(from: string, to: string): Promise<void> {
		const read = { store: from, readOnly: true };
		const labelSets = await this.call(from, 'query', { ...read, cypher: 'MATCH (n) RETURN DISTINCT labels(n) AS labels' });
		const constrained = new Set<string>();
		for (const { labels } of labelSets.rows as { labels: string[] }[]) {
			for (const label of labels.filter((l) => !constrained.has(l))) {
				constrained.add(label);
				await this.callWrite(to, { cypher: `CREATE CONSTRAINT IF NOT EXISTS FOR (n:${ident(label)}) REQUIRE n.key IS UNIQUE` });
			}
			const pattern = labels.map((l) => `:${ident(l)}`).join('');
			// DISTINCT keeps label order, but the pattern matches any order.
			await this.copyPart(
				from,
				`MATCH (n${pattern}) WHERE labels(n) = $labels AND id(n) > $after ` +
					'RETURN id(n) AS cursor, properties(n) AS p ORDER BY id(n) LIMIT $limit',
				to,
				`UNWIND $rows AS row CREATE (n${pattern}) SET n = row.p`,
				{ labels }
			);
		}
		const patterns = await this.call(from, 'query', {
			...read,
			cypher: 'MATCH (a)-[r]->(b) RETURN DISTINCT labels(a)[0] AS a, type(r) AS type, labels(b)[0] AS b'
		});
		for (const { a, type, b } of patterns.rows as { a: string | null; type: string; b: string | null }[]) {
			if (a === null || b === null) throw new RuntimeError('unavailable', `cannot fork ${from}: a ${type} relationship has an endpoint without a label`);
			const [la, lb, t] = [ident(a), ident(b), ident(type)];
			// A node with several labels matches all of them; copy its relationships under the first only.
			await this.copyPart(
				from,
				`MATCH (a:${la})-[r:${t}]->(b:${lb}) WHERE labels(a)[0] = $la AND labels(b)[0] = $lb AND id(r) > $after ` +
					'RETURN id(r) AS cursor, a.key AS a, b.key AS b, properties(r) AS p ORDER BY id(r) LIMIT $limit',
				to,
				`UNWIND $rows AS row MATCH (a:${la} {key: row.a}) MATCH (b:${lb} {key: row.b}) CREATE (a)-[r:${t}]->(b) SET r = row.p`,
				{ la: a, lb: b }
			);
		}
		const source = await this.readStats(from);
		const copy = await this.readStats(to, true);
		if (copy.nodes !== source.nodes || copy.relationships !== source.relationships) {
			throw new RuntimeError(
				'unavailable',
				`the copy of ${from} has ${copy.nodes} nodes and ${copy.relationships} relationships instead of ${source.nodes} and ${source.relationships}; every related node needs a key`
			);
		}
	}

	// ORDER BY with SKIP retains the skipped rows too, exceeding the interactive
	// limit on later pages. The source is held against writes, so its internal
	// ids are stable for this copy, including on parallel edges and unkeyed nodes.
	private async copyPart(from: string, read: string, to: string, write: string, params: Params = {}): Promise<void> {
		let after = -1;
		for (;;) {
			const { rows, chunks, cursor } = await this.export(from, read, { ...params, after, limit: COPY_PAGE }, SEED_BATCH, true);
			for (const rowsJson of chunks) await this.callWrite(to, { cypher: write, rowsJson });
			if (rows < COPY_PAGE) return;
			if (cursor === undefined || !Number.isSafeInteger(cursor) || cursor <= after)
				throw new RuntimeError('engine', 'The fork did not advance to a new record.');
			after = cursor;
		}
	}

	/** Read rows to write elsewhere. Up to two statements: the read, and a check of its types. */
	private export(store: string, cypher: string, params: Params | undefined, chunkSize: number, withCursor = false) {
		return this.call(store, 'export', { store, cypher, params, chunkSize, withCursor }, this.callTimeoutMs + this.statementTimeoutMs);
	}

	private async callWrite(store: string, statement: Statement): Promise<void> {
		const result = await this.call(store, 'write', { store, statements: [statement], tx: true }, undefined, true);
		await this.committed(store, result.bookmark, changedElements(result), true);
	}

	/** Count what a store holds. For use while holding it. */
	private async readStats(store: string, duringOpen = false): Promise<StoreStats> {
		const info = this.info(store);
		// Two statements, each with its own time limit.
		const stats = await this.call(store, 'stats', { store }, this.callTimeoutMs + this.statementTimeoutMs, duringOpen);
		info.nodes = stats.nodes;
		info.relationships = stats.relationships;
		this.notify();
		return stats;
	}

	/** Still holding the store exclusively. Checkpoint separately so even a worker
	 * failure here cannot turn a confirmed commit into a failed write. */
	private async committed(store: string, bookmark: string | null, changed: number, duringOpen = false): Promise<void> {
		const info = this.stores.get(store);
		if (!info || !bookmark) return;
		info.bookmark = bookmark;
		this.notify();
		if (info.kind !== 'opfs' || changed < CHECKPOINT_ELEMENTS) return;
		try {
			await this.call(store, 'checkpoint', { store }, this.callTimeoutMs, duringOpen);
		} catch {
			this.say('warn', `${store}: write committed, but the checkpoint failed. Reopening may take longer.`);
		}
	}

	private assertWritable(store: string): void {
		if (this.info(store).kind === 'bundle-readonly') {
			throw new RuntimeError('read-only', `store "${store}" is read-only reference data`);
		}
	}

	private info(store: string): StoreInfo {
		const info = this.stores.get(store);
		if (!info) throw new RuntimeError('unavailable', `no store "${store}"`);
		return info;
	}

	private assertReady(store: string): void {
		const info = this.info(store);
		if (info.status === 'ready') return;
		const why = info.detail ? `: ${info.detail}` : '';
		throw new RuntimeError('unavailable', `store "${store}" is ${info.status}${why}`);
	}

	/** The link to the worker that has a store open now. */
	private link(store: string, duringOpen = false): WorkerLink {
		if (!duringOpen) this.assertReady(store);
		const { worker } = this.info(store);
		const link = this.workers.get(worker)?.link;
		if (!link) throw new RuntimeError('unavailable', `worker "${worker}" is not running`);
		return link;
	}

	private async call<K extends OpName>(
		store: string,
		op: K,
		args: Ops[K]['args'],
		timeoutMs = this.callTimeoutMs,
		duringOpen = false
	): Promise<Ops[K]['result']> {
		return this.link(store, duringOpen).call(op, args, timeoutMs);
	}

	/**
	 * Run a task while holding stores, some shared with other readers and some
	 * alone: after everything queued on them before that it cannot share with, and
	 * before everything of that sort queued after. All of a task's stores must be
	 * named here. It takes its place in every queue at once, so two tasks cannot
	 * wait for each other; taking another store from inside a task could.
	 */
	private hold<T>(shared: string[], alone: string[], task: () => Promise<T>): Promise<T> {
		const before = [...shared.map((store) => this.chains.get(store)?.alone), ...alone.map((store) => this.chains.get(store)?.all)];
		// A newly added store did not exist when recycling took its queue places.
		for (const name of [...shared, ...alone]) {
			const info = this.stores.get(name);
			if (info) before.push(this.workers.get(info.worker)?.recycling);
		}
		const next = Promise.all(before).then(task);
		// Without the result: a chain lives as long as its store, and would keep it.
		const settled = next.then(
			() => {},
			() => {}
		);
		for (const store of shared) {
			const chain = this.chains.get(store);
			this.chains.set(store, { alone: chain?.alone ?? Promise.resolve(), all: Promise.all([chain?.all, settled]).then(() => {}) });
		}
		for (const store of alone) this.chains.set(store, { alone: settled, all: settled });
		return next;
	}

	private set(info: StoreInfo, status: StoreStatus, detail: string): void {
		info.status = status;
		info.detail = detail;
		this.notify();
	}

	private say(level: LogEntry['level'], message: string): void {
		this.log.push({ at: Date.now(), level, message });
		if (this.log.length > 100) this.log.shift();
		this.notify();
	}

	// Many fields change together; tell listeners once per turn.
	private notify(): void {
		if (this.notifyQueued) return;
		this.notifyQueued = true;
		queueMicrotask(() => {
			this.notifyQueued = false;
			const state = this.snapshot();
			for (const listener of this.listeners) listener(state);
		});
	}
}

function openSpec({ kind, name, preview, source }: StoreInfo): OpenSpec {
	if (kind === 'opfs') return { kind: 'opfs', opfsName: opfsName(name), preview };
	return { kind: source?.type === 'bundle' ? 'bundle' : 'memory', preview };
}

/** Wait for a promise, but no longer than until the signal. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

// Whether a durable store was filled with placeholder content is kept beside it,
// in the same origin's storage, because the pack may have changed since.
const markKey = (store: string) => `wdm:placeholder:${store}`;

function rememberMark(store: string, placeholder: boolean): void {
	try {
		localStorage.setItem(markKey(store), String(placeholder));
	} catch {
		// Storage is off or full: the mark reads as unknown next time.
	}
}

function forgetMark(store: string): void {
	try {
		localStorage.removeItem(markKey(store));
	} catch {
		// Storage is off: there is no mark either.
	}
}

function recallMark(store: string): boolean | 'unknown' {
	try {
		const mark = localStorage.getItem(markKey(store));
		return mark === null ? 'unknown' : mark === 'true';
	} catch {
		return 'unknown';
	}
}

// A worker resolves relative URLs against its own script, not the page.
const absolute = (url: string) => new URL(url, globalThis.location.href).href;

async function compileEngine(url: string): Promise<WebAssembly.Module> {
	try {
		return await WebAssembly.compileStreaming(fetch(url));
	} catch {
		// Streaming compilation needs the `application/wasm` content type; some
		// static hosts do not send it.
		return WebAssembly.compile(await (await fetch(url)).arrayBuffer());
	}
}

/**
 * The standing layout from the build plan: two reference stores sharing a
 * worker, and the durable workspace in a worker of its own. Scenario forks are
 * added on demand in a third. `knowledge` opens from a prebuilt bundle when one
 * is given, and is seeded from its pack otherwise.
 */
export function defaultStores(
	manifestUrl: (pack: 'knowledge' | 'atlas') => string,
	knowledgeBundle?: { url: string; sha256?: string; placeholder?: boolean }
): StoreSpec[] {
	const knowledge: StoreSource = knowledgeBundle
		? { type: 'bundle', ...knowledgeBundle }
		: { type: 'pack', url: manifestUrl('knowledge') };
	return [
		{ name: 'knowledge', kind: 'bundle-readonly', worker: 'reference', memoryBudgetBytes: STANDING_WORKER_BYTES, source: knowledge },
		{ name: 'atlas', kind: 'bundle-readonly', worker: 'reference', memoryBudgetBytes: STANDING_WORKER_BYTES, source: { type: 'pack', url: manifestUrl('atlas') } },
		{ name: 'workspace', kind: 'opfs', worker: 'workspace', memoryBudgetBytes: STANDING_WORKER_BYTES }
	];
}
