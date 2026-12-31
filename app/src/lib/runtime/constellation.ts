// The coordinator: one object on the page thread that knows every store, which
// worker hosts it, and how to bring it back.
//
// Relate has no cross-database query, so this is the federation layer. Stores
// share stable keys and nothing else; `transfer` reads rows in one store and
// writes them into another. Everything the engine does happens in workers.

import { claimStore, type Claim } from './locks';
import { ident } from './pack';
import {
	RuntimeError,
	type EngineOptions,
	type OpName,
	type OpenSpec,
	type Ops,
	type Params,
	type QueryResult,
	type Row,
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
const LONG_CALL_MS = 10 * 60_000;
const SEED_BATCH = 5_000;
const COPY_PAGE = 50_000;
const MAX_RESTARTS_PER_MINUTE = 3;

interface WorkerSlot {
	info: WorkerInfo;
	link: WorkerLink | null;
	ready: Promise<void>;
	restartTimes: number[];
}

export class Constellation {
	private readonly specs = new Map<string, StoreSpec>();
	private readonly stores = new Map<string, StoreInfo>();
	private readonly workers = new Map<string, WorkerSlot>();
	private readonly claims = new Map<string, Claim>();
	/** One chain per store: a transaction spans several calls and must not interleave. */
	private readonly chains = new Map<string, Promise<unknown>>();
	private readonly listeners = new Set<(state: ConstellationState) => void>();
	private readonly log: LogEntry[] = [];
	private readonly callTimeoutMs: number;
	private readonly statementTimeoutMs: number;
	private readonly memoryBudgetBytes: number;
	private readonly scenarioWorkers: string[];
	private readonly engineOptions: EngineOptions;
	private engine: Promise<WebAssembly.Module> | null = null;
	private engineCompileMs: number | null = null;
	private notifyQueued = false;
	private forks = 0;

	constructor(private readonly options: ConstellationOptions) {
		this.callTimeoutMs = options.callTimeoutMs ?? 60_000;
		this.statementTimeoutMs = options.statementTimeoutMs ?? 30_000;
		this.memoryBudgetBytes = options.memoryBudgetBytes ?? 1024 * MIB;
		this.scenarioWorkers = options.scenarioWorkers ?? ['scenarios'];
		this.engineOptions = { expressionMemoryLimit: 64 * MIB, ...options.engineOptions };
	}

	// ---- observation ---------------------------------------------------------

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
	 * any of them commits or is reopened. Compare for equality, not order.
	 */
	version(...stores: string[]): string {
		return stores.map((name) => `${name}@${this.stores.get(name)?.epoch ?? 0}:${this.stores.get(name)?.bookmark ?? '-'}`).join('|');
	}

	// ---- lifecycle -----------------------------------------------------------

	/** Open every configured store. Resolves when each is ready, failed or owned elsewhere. */
	async boot(): Promise<void> {
		await Promise.all(this.options.stores.map((spec) => this.addStore(spec)));
	}

	/** Register a store and open it. Never rejects: failures land in the store's status. */
	async addStore(spec: StoreSpec): Promise<StoreInfo> {
		if (this.specs.has(spec.name)) throw new RuntimeError('unavailable', `store "${spec.name}" already exists`);
		this.specs.set(spec.name, spec);
		const info: StoreInfo = {
			...spec,
			status: 'opening',
			detail: '',
			nodes: null,
			relationships: null,
			bookmark: null,
			epoch: 0,
			openMs: null,
			seed: null
		};
		this.stores.set(spec.name, info);
		this.notify();

		if (spec.kind !== 'opfs') {
			await this.openStore(info, 'initial');
			return info;
		}
		// A durable store is opened only while this tab holds its name.
		await new Promise<void>((settled) => {
			const claim = claimStore(spec.name, {
				onGranted: () => void this.openStore(info, 'initial').then(settled),
				onHeld: () => {
					this.set(info, 'owned-elsewhere', 'Open in another tab. Close it there, or take it over here.');
					settled();
				},
				onHandover: async () => {
					await this.closeHandle(info).catch(() => {});
					this.set(info, 'owned-elsewhere', 'Handed over to another tab.');
					this.say('warn', `${info.name}: handed over to another tab`);
				}
			});
			this.claims.set(spec.name, claim);
		});
		return info;
	}

	/** Ask the tab that owns a durable store to hand it to this one. */
	takeOver(store: string): void {
		this.claims.get(store)?.requestHandover();
	}

	/** Close a store and forget it. An OPFS store keeps its data on disk. */
	async removeStore(store: string): Promise<void> {
		const info = this.info(store);
		await this.closeHandle(info).catch(() => {});
		this.claims.get(store)?.release();
		this.claims.delete(store);
		this.specs.delete(store);
		this.stores.delete(store);
		this.notify();
	}

	/** Stop every worker and release every claim. */
	dispose(): void {
		for (const claim of this.claims.values()) claim.release();
		for (const slot of this.workers.values()) slot.link?.dispose();
		this.listeners.clear();
	}

	// ---- queries -------------------------------------------------------------

	/** A read. The engine itself refuses a statement that would write. */
	query(
		store: string,
		cypher: string,
		params?: Params,
		options: { bigint?: boolean; timeoutMs?: number } = {}
	): Promise<QueryResult> {
		return this.serial(store, () => this.call(store, 'query', { store, cypher, params, readOnly: true, ...options }));
	}

	/** A write, committed as one transaction. Records the store's new bookmark. */
	execute(store: string, cypher: string, params?: Params): Promise<WriteResult> {
		this.assertWritable(store);
		return this.serial(store, async () => {
			const result = await this.call(store, 'write', { store, statements: [{ cypher, params }], tx: true });
			this.committed(store, result.bookmark);
			return result;
		});
	}

	/**
	 * Read here, write there. Rows from `from` are bound as `$rows` to a write in
	 * `to`, in bounded chunks inside one transaction, so the target either gets
	 * every row or none. The two stores share keys; that is the only join.
	 */
	async transfer(request: TransferRequest): Promise<TransferReport> {
		this.assertWritable(request.to);
		if (request.from === request.to) {
			// The target's queue is held for the whole transaction, so a read of the
			// same store from inside it would wait on itself.
			throw new RuntimeError('unavailable', 'transfer needs two different stores; use execute within one');
		}
		const chunkSize = request.chunkSize ?? SEED_BATCH;
		const report: TransferReport = { rows: 0, chunks: 0, readMs: 0, writeMs: 0, bookmark: null };
		const { to } = request;

		const pages = async function* (self: Constellation): AsyncGenerator<Row[]> {
			if (!request.pageSize) {
				yield (await self.query(request.from, request.read, request.params)).rows;
				return;
			}
			for (let skip = 0; ; skip += request.pageSize) {
				const params = { ...request.params, skip, limit: request.pageSize };
				const { rows } = await self.query(request.from, request.read, params);
				if (rows.length > 0) yield rows;
				if (rows.length < request.pageSize) return;
			}
		};

		await this.serial(to, async () => {
			await this.call(to, 'begin', { store: to });
			try {
				let mark = performance.now();
				for await (const rows of pages(this)) {
					report.readMs += performance.now() - mark;
					mark = performance.now();
					for (let i = 0; i < rows.length; i += chunkSize) {
						const statements = [{ cypher: request.write, params: { rows: rows.slice(i, i + chunkSize) } }];
						await this.call(to, 'write', { store: to, statements, tx: false });
						report.chunks += 1;
					}
					report.rows += rows.length;
					report.writeMs += performance.now() - mark;
					mark = performance.now();
				}
				report.bookmark = (await this.call(to, 'commit', { store: to })).bookmark;
			} catch (err) {
				// If the worker died the transaction died with it.
				await this.call(to, 'rollback', { store: to }).catch(() => {});
				throw err;
			}
		});
		this.committed(to, report.bookmark);
		await this.refreshStats(to);
		return report;
	}

	/**
	 * Copy a store into a new in-memory scenario store by dump and load. Every
	 * node must carry a `key`. Property values cross as JSON, so points and
	 * temporals would need rebuilding; the reference packs hold neither yet.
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
		await this.refreshStats(store);
		const info = this.info(store);
		return { nodes: info.nodes ?? 0, relationships: info.relationships ?? 0 };
	}

	/** Refresh the counts of every open store and the memory figure of every worker. */
	async refresh(): Promise<void> {
		const open = [...this.stores.values()].filter((store) => store.status === 'ready');
		await Promise.all(open.map((store) => this.refreshStats(store.name).catch(() => {})));
	}

	// ---- failure handling ----------------------------------------------------

	/** Replace a worker and reopen its stores. Also the way to give its memory back. */
	async restartWorker(workerId: string, reason = 'restarted on request'): Promise<void> {
		const slot = this.workers.get(workerId);
		if (!slot) throw new RuntimeError('unavailable', `no worker "${workerId}"`);
		await this.recover(slot, new RuntimeError('worker-died', reason));
	}

	/** Failure injection, for the recovery test and the "kill a worker" button. */
	async injectFailure(workerId: string, action: Ops['debug']['args']['action'], timeoutMs?: number): Promise<void> {
		const slot = this.workers.get(workerId);
		if (!slot?.link) throw new RuntimeError('unavailable', `no worker "${workerId}"`);
		const recovered = this.nextRecovery(workerId);
		// The call itself may resolve (crash), reject (trap) or never answer (hang).
		slot.link.call('debug', { action }, timeoutMs ?? this.callTimeoutMs).catch(() => {});
		await recovered;
	}

	private nextRecovery(workerId: string): Promise<void> {
		const before = this.workers.get(workerId)?.info.restarts ?? 0;
		return new Promise((resolve) => {
			const stop = this.subscribe((state) => {
				const worker = state.workers.find((w) => w.id === workerId);
				if (worker && worker.restarts > before && worker.status !== 'restarting') {
					queueMicrotask(() => stop());
					resolve();
				}
			});
		});
	}

	private async recover(slot: WorkerSlot, error: RuntimeError): Promise<void> {
		const id = slot.info.id;
		if (slot.info.status === 'restarting') {
			// The replacement died while its stores were reopening. The recovery
			// in flight sees its calls fail; do not start a second one on top.
			slot.info.status = 'failed';
			slot.info.lastFailure = error.message;
			slot.link = null;
			this.say('error', `worker "${id}" failed again while recovering: ${error.message}`);
			return;
		}
		slot.info.status = 'restarting';
		slot.info.lastFailure = error.message;
		slot.link?.dispose(error.message);
		slot.link = null;
		const mine = [...this.stores.values()].filter((store) => store.worker === id && store.status !== 'closed');
		for (const store of mine) {
			if (store.status !== 'owned-elsewhere') this.set(store, 'failed', `Worker "${id}" failed: ${error.message}`);
		}
		this.say('error', `worker "${id}" failed (${error.kind}): ${error.message}. Replacing it.`);

		const minuteAgo = Date.now() - 60_000;
		slot.restartTimes = slot.restartTimes.filter((at) => at > minuteAgo);
		if (slot.restartTimes.length >= MAX_RESTARTS_PER_MINUTE) {
			slot.info.status = 'failed';
			slot.info.restarts += 1;
			this.say('error', `worker "${id}" keeps failing; giving up. Reload the page to try again.`);
			this.notify();
			return;
		}
		slot.restartTimes.push(Date.now());

		slot.ready = this.start(slot);
		const started = await slot.ready.then(
			() => true,
			() => false
		);
		const failed = mine.filter((store) => store.status === 'failed');
		if (started) await Promise.all(failed.map((store) => this.openStore(store, 'recovery')));
		slot.info.restarts += 1;
		if (!started) {
			slot.info.status = 'failed';
			this.say('error', `worker "${id}" could not be replaced: ${slot.info.lastFailure}`);
		} else if (slot.info.status === 'restarting') {
			slot.info.status = 'ready';
			this.say('info', `worker "${id}" replaced; ${failed.length} store(s) handled.`);
		}
		this.notify();
	}

	// ---- internals -----------------------------------------------------------

	private slot(workerId: string): WorkerSlot {
		let slot = this.workers.get(workerId);
		if (!slot) {
			slot = {
				info: { id: workerId, status: 'starting', wasmBytes: 0, restarts: 0, initMs: null, lastFailure: null },
				link: null,
				ready: Promise.resolve(),
				restartTimes: []
			};
			this.workers.set(workerId, slot);
			slot.ready = this.start(slot);
		}
		return slot;
	}

	private start(slot: WorkerSlot): Promise<void> {
		// Compile once, instantiate per worker: a replacement worker skips the
		// download and the compile, which is most of a cold start.
		if (!this.engine) {
			const began = performance.now();
			this.engine = compileEngine(this.options.wasmUrl);
			void this.engine.then(() => (this.engineCompileMs = performance.now() - began)).catch(() => {});
		}
		const link = new WorkerLink(this.options.spawn(slot.info.id), {
			onDead: (error) => void this.recover(slot, error),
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
			if (slot.info.status === 'starting') slot.info.status = 'failed';
			slot.info.lastFailure = err instanceof Error ? err.message : String(err);
			this.notify();
		});
		return ready;
	}

	private memory(slot: WorkerSlot, bytes: number): void {
		if (bytes === slot.info.wasmBytes) return;
		const wasUnder = slot.info.wasmBytes <= this.memoryBudgetBytes;
		slot.info.wasmBytes = bytes;
		if (wasUnder && bytes > this.memoryBudgetBytes) {
			this.say('warn', `worker "${slot.info.id}" is over its memory budget (${Math.round(bytes / MIB)} MiB). Restart it to give memory back.`);
		}
		this.notify();
	}

	private async openStore(info: StoreInfo, why: 'initial' | 'recovery'): Promise<void> {
		const { name, source } = info;
		try {
			if (why === 'recovery' && source?.type === 'fork') {
				// Its edits existed only in the dead worker's memory.
				this.set(info, 'lost', 'In-memory fork lost with its worker. Fork again to start over.');
				return;
			}
			this.set(info, 'opening', '');
			info.epoch += 1;
			info.bookmark = null;
			const slot = this.slot(info.worker);
			await slot.ready;
			info.openMs = (await this.openHandle(info)).openMs;

			if (source?.type === 'pack' && (info.kind !== 'opfs' || (await this.isEmpty(name)))) {
				this.set(info, 'seeding', '');
				const args = { store: name, manifestUrl: absolute(source.url), batch: SEED_BATCH };
				info.seed = await this.call(name, 'seed', args, LONG_CALL_MS, true);
				info.bookmark = info.seed.bookmark;
			} else if (source?.type === 'fork') {
				this.set(info, 'seeding', `copying ${source.from}`);
				await this.copyGraph(source.from, name);
			}
			const stats = await this.call(name, 'stats', { store: name }, undefined, true);
			info.nodes = stats.nodes;
			info.relationships = stats.relationships;
			const how = info.kind === 'opfs' ? 'reopened from disk' : source?.type === 'bundle' ? 'reopened from its bundle' : 'seeded again';
			const detail = why === 'recovery' ? `Recovered: ${how}.` : '';
			this.set(info, 'ready', detail);
			this.say('info', `${name}: ready (${stats.nodes} nodes, ${stats.relationships} relationships)${detail ? `. ${detail}` : ''}`);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.set(info, 'failed', message);
			this.say('error', `${name}: ${message}`);
		}
	}

	private async openHandle(info: StoreInfo): Promise<{ openMs: number }> {
		const spec = this.openSpec(info);
		// A replaced worker's OPFS handles are released a moment after it stops.
		for (let attempt = 0; ; attempt += 1) {
			try {
				const args = { store: info.name, spec, statementTimeoutMs: this.statementTimeoutMs, engineOptions: this.engineOptions };
				return await this.call(info.name, 'open', args, LONG_CALL_MS, true);
			} catch (err) {
				const locked = err instanceof RuntimeError && err.kind === 'host' && /lock|NoModificationAllowed/i.test(err.message);
				if (!locked || attempt >= 5) throw err;
				await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
			}
		}
	}

	private openSpec(info: StoreInfo): OpenSpec {
		if (info.kind === 'opfs') return { kind: 'opfs', opfsName: `wdm-${info.name}`, preview: info.preview };
		if (info.source?.type === 'bundle') return { kind: 'bundle', url: absolute(info.source.url), sha256: info.source.sha256, preview: info.preview };
		return { kind: 'memory', preview: info.preview };
	}

	private async closeHandle(info: StoreInfo): Promise<void> {
		if (info.status !== 'ready' && info.status !== 'seeding') return;
		await this.serial(info.name, () => this.call(info.name, 'close', { store: info.name }, undefined, true));
		this.set(info, 'closed', '');
	}

	private async isEmpty(store: string): Promise<boolean> {
		const args = { store, cypher: 'MATCH (n) RETURN n LIMIT 1', readOnly: true };
		return (await this.call(store, 'query', args, undefined, true)).rows.length === 0;
	}

	/**
	 * Dump `from` and load it into the empty store `to`, one label set and one
	 * relationship pattern at a time. Relationships find their endpoints by the
	 * first label and `key`.
	 */
	private async copyGraph(from: string, to: string): Promise<void> {
		const labelSets = await this.query(from, 'MATCH (n) RETURN DISTINCT labels(n) AS labels');
		const constrained = new Set<string>();
		for (const { labels } of labelSets.rows as { labels: string[] }[]) {
			for (const label of labels.filter((l) => !constrained.has(l))) {
				constrained.add(label);
				await this.callWrite(to, `CREATE CONSTRAINT IF NOT EXISTS FOR (n:${ident(label)}) REQUIRE n.key IS UNIQUE`);
			}
			const pattern = labels.map((l) => `:${ident(l)}`).join('');
			await this.copyPart(
				from,
				`MATCH (n${pattern}) WHERE size(labels(n)) = ${labels.length} RETURN properties(n) AS p ORDER BY n.key SKIP $skip LIMIT $limit`,
				to,
				`UNWIND $rows AS row CREATE (n${pattern}) SET n = row.p`
			);
		}
		const patterns = await this.query(
			from,
			'MATCH (a)-[r]->(b) RETURN DISTINCT labels(a)[0] AS a, type(r) AS type, labels(b)[0] AS b'
		);
		for (const { a, type, b } of patterns.rows as { a: string; type: string; b: string }[]) {
			const [la, lb, t] = [ident(a), ident(b), ident(type)];
			await this.copyPart(
				from,
				`MATCH (a:${la})-[r:${t}]->(b:${lb}) RETURN a.key AS a, b.key AS b, properties(r) AS p ORDER BY a, b SKIP $skip LIMIT $limit`,
				to,
				`UNWIND $rows AS row MATCH (a:${la} {key: row.a}) MATCH (b:${lb} {key: row.b}) CREATE (a)-[r:${t}]->(b) SET r = row.p`
			);
		}
	}

	// `transfer` refuses a target that is not yet `ready`; a store being filled
	// during its own open goes through this instead. Pages are large because the
	// engine has no cursor: each SKIP/LIMIT page costs about one full scan.
	private async copyPart(from: string, read: string, to: string, write: string): Promise<void> {
		for (let skip = 0; ; skip += COPY_PAGE) {
			const { rows } = await this.query(from, read, { skip, limit: COPY_PAGE });
			for (let i = 0; i < rows.length; i += SEED_BATCH) {
				await this.callWrite(to, write, { rows: rows.slice(i, i + SEED_BATCH) });
			}
			if (rows.length < COPY_PAGE) return;
		}
	}

	private async callWrite(store: string, cypher: string, params?: Params): Promise<void> {
		const result = await this.call(store, 'write', { store, statements: [{ cypher, params }], tx: true }, undefined, true);
		this.committed(store, result.bookmark);
	}

	private async refreshStats(store: string): Promise<void> {
		const info = this.info(store);
		const stats = await this.serial(store, () => this.call(store, 'stats', { store }));
		info.nodes = stats.nodes;
		info.relationships = stats.relationships;
		this.notify();
	}

	private committed(store: string, bookmark: string | null): void {
		const info = this.stores.get(store);
		if (!info || !bookmark) return;
		info.bookmark = bookmark;
		this.notify();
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

	private call<K extends OpName>(
		store: string,
		op: K,
		args: Ops[K]['args'],
		timeoutMs = this.callTimeoutMs,
		duringOpen = false
	): Promise<Ops[K]['result']> {
		const info = this.info(store);
		if (!duringOpen && info.status !== 'ready') {
			const why = info.detail ? `: ${info.detail}` : '';
			return Promise.reject(new RuntimeError('unavailable', `store "${store}" is ${info.status}${why}`));
		}
		const link = this.workers.get(info.worker)?.link;
		if (!link) return Promise.reject(new RuntimeError('unavailable', `worker "${info.worker}" is not running`));
		return link.call(op, args, timeoutMs);
	}

	private serial<T>(store: string, task: () => Promise<T>): Promise<T> {
		const previous = this.chains.get(store) ?? Promise.resolve();
		const next = previous.then(task, task);
		this.chains.set(
			store,
			next.catch(() => {})
		);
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
	knowledgeBundle?: { url: string; sha256?: string }
): StoreSpec[] {
	const knowledge: StoreSource = knowledgeBundle
		? { type: 'bundle', ...knowledgeBundle }
		: { type: 'pack', url: manifestUrl('knowledge') };
	return [
		{ name: 'knowledge', kind: 'bundle-readonly', worker: 'reference', source: knowledge },
		{ name: 'atlas', kind: 'bundle-readonly', worker: 'reference', source: { type: 'pack', url: manifestUrl('atlas') } },
		{ name: 'workspace', kind: 'opfs', worker: 'workspace' }
	];
}
