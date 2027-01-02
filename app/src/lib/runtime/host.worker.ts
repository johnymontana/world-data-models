// A store host: a dedicated worker that owns one WebAssembly engine instance
// and the Relate handles opened in it. All handles in one instance share one
// linear memory that never shrinks, and a trap kills every one of them, so the
// coordinator decides which stores share a host and replaces the whole worker
// to recover or to give memory back.

import { initSync, RelateDb } from '@relate/relate-wasm';
import { parseEnvelope } from '@relate/relate-wasm/envelope.js';
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import type { Router } from '@johnymontana/spatially-relate';
import { fetchVerified, sha256Hex, VerifiedPack } from '../packs/verified';
import { carriedRows } from './carry';
import { checkManifest, constraintStatement, identityText, loadOrder, loadStatement, type PackManifest } from './pack';
import type { ErrorKind, OpName, Ops, Params, QueryResult, Request, Response, SeedReport, WriteResult } from './protocol';

interface Envelope {
	columns: string[];
	rows: Record<string, unknown>[];
	stats: Record<string, number>;
	elapsed_ms?: number;
	error: string | null;
}

class HostError extends Error {
	constructor(
		readonly kind: ErrorKind,
		message: string
	) {
		super(message);
	}
}

// Typed by hand: the page's `dom` lib and the `webworker` lib cannot both be loaded.
const scope = self as unknown as {
	onmessage: ((event: MessageEvent<Request>) => void) | null;
	postMessage(message: Response): void;
};

const stores = new Map<string, RelateDb>();
/** Snapshots belong to a particular read-only handle. */
const routers = new Map<string, Router>();
/** Each store's standing statement bound, restored after a per-query override. */
const timeouts = new Map<string, number>();
/** Stores holding reference data: only their seeding writes. */
const references = new Set<string>();
/** Stores with a transaction open across calls. */
const transactions = new Set<string>();
/** Downloads that are verified and wait for their store's `open` or `seed`. */
const bundles = new Map<string, { bytes: Uint8Array; fetchMs: number }>();
/** The download each store waits for now. One that its store was closed on is not kept. */
const downloads = new Map<string, object>();
const packs = new Map<string, { manifest: PackManifest; url: string; sha256: string; texts: Map<string, string>; fetchMs: number }>();
let memory: WebAssembly.Memory | null = null;
let spatialMemory: WebAssembly.Memory | null = null;
/** Set by the first trap: nothing in this instance can be trusted afterwards. */
let trapped: string | null = null;

const wasmBytes = () => (memory?.buffer.byteLength ?? 0) + (spatialMemory?.buffer.byteLength ?? 0);
const now = () => performance.now();

function handle(store: string): RelateDb {
	const db = stores.get(store);
	if (!db) throw new HostError('host', `store "${store}" is not open in this worker`);
	return db;
}

// `JSON.stringify` refuses BigInt; emit it as a raw integer token where the
// platform can, so 64-bit keys survive the trip into the engine.
const rawJson = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
function encodeParams(params: Params | undefined): string | null {
	if (!params) return null;
	return JSON.stringify(params, (key, value) => {
		// JSON would write null, and setting a property to null deletes it.
		if (typeof value === 'number' && !Number.isFinite(value)) throw new HostError('engine', `parameter "${key}" is ${value}, which cannot be sent to the engine`);
		if (typeof value !== 'bigint') return value;
		if (rawJson) return rawJson(value.toString());
		if (!Number.isSafeInteger(Number(value))) throw new HostError('engine', `parameter "${key}" is ${value}, which this browser cannot send exactly`);
		return Number(value);
	});
}

/** Run one statement. Engine failures arrive in the envelope, not as throws. */
function run(db: RelateDb, cypher: string, paramsJson: string | null, readOnly = false, bigint = false): Envelope {
	const text = db.execute(cypher, paramsJson, readOnly ? { readOnly: true } : undefined);
	const envelope = (bigint ? parseEnvelope(text) : JSON.parse(text)) as Envelope;
	if (envelope.error) throw new HostError('engine', envelope.error);
	return envelope;
}

function result(envelope: Envelope): QueryResult {
	return { columns: envelope.columns, rows: envelope.rows, elapsedMs: envelope.elapsed_ms ?? 0 };
}

function count(db: RelateDb, cypher: string): number {
	return Number(run(db, cypher, null, true).rows[0]?.n ?? 0);
}

function writable(store: string): RelateDb {
	if (references.has(store)) throw new HostError('host', `store "${store}" is read-only reference data`);
	return handle(store);
}

/** Reject a download that stalls. It cannot be aborted, only given up on. */
function within<T>(ms: number, what: string, download: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new HostError('host', `${what} did not arrive within ${ms} ms`)), ms);
		download.then(resolve, reject).finally(() => clearTimeout(timer));
	});
}

async function fetchSource({ store, source, timeoutMs }: Ops['fetch']['args']): Promise<Ops['fetch']['result']> {
	const start = now();
	const download = {};
	downloads.set(store, download);
	const keep = (save: () => void) => {
		if (downloads.get(store) !== download) throw new HostError('host', `store "${store}" was closed during its download`);
		downloads.delete(store);
		save();
	};
	if (source.type === 'bundle') {
		const bytes = await within(timeoutMs, source.url, fetchVerified(source.url, source.sha256));
		keep(() => bundles.set(store, { bytes, fetchMs: now() - start }));
		return { placeholder: false };
	}
	const pack = await within(timeoutMs, source.manifestUrl, VerifiedPack.open(source.manifestUrl));
	const manifest = checkManifest(pack.manifest);
	if ((await sha256Hex(identityText(manifest.parts))) !== manifest.sha256) {
		throw new HostError('host', `pack ${manifest.name}: its sha256 is not that of its parts`);
	}
	const texts = new Map<string, string>();
	for (const { file } of manifest.parts) texts.set(file, await within(timeoutMs, file, pack.text(file)));
	keep(() => packs.set(store, { manifest, url: pack.url, sha256: pack.sha256, texts, fetchMs: now() - start }));
	return { placeholder: manifest.placeholder === true };
}

async function open({ store, spec, reference, statementTimeoutMs, engineOptions }: Ops['open']['args']): Promise<Ops['open']['result']> {
	if (stores.has(store)) throw new HostError('host', `store "${store}" is already open`);
	let start = now();
	let db: RelateDb;
	if (spec.kind === 'memory') {
		db = new RelateDb(false, spec.preview, engineOptions);
	} else if (spec.kind === 'opfs') {
		db = await RelateDb.open(`opfs://${spec.opfsName}`, false, spec.preview, engineOptions);
	} else {
		const bundle = bundles.get(store);
		if (!bundle) throw new HostError('host', `the bundle of store "${store}" has not been fetched`);
		bundles.delete(store);
		db = RelateDb.openBundle(bundle.bytes, spec.preview, engineOptions);
		start -= bundle.fetchMs;
	}
	// A statement that runs away is ended by the engine, which keeps the store
	// usable. Cancellation by flag would need cross-origin isolation.
	db.setStatementTimeout(statementTimeoutMs);
	stores.set(store, db);
	timeouts.set(store, statementTimeoutMs);
	if (reference) references.add(store);
	return { openMs: now() - start };
}

function seed({ store, batch }: Ops['seed']['args']): SeedReport {
	const db = handle(store);
	const pack = packs.get(store);
	if (!pack) throw new HostError('host', `the pack of store "${store}" has not been fetched`);
	packs.delete(store);
	const { manifest, texts, fetchMs } = pack;
	const start = now();
	for (const part of manifest.parts) if (part.kind === 'node') run(db, constraintStatement(part), null);
	// One transaction for the whole pack: a durable store is filled or still
	// empty, and an empty one is seeded again when it is next opened.
	let bookmark: string | null;
	db.begin();
	try {
		for (const part of loadOrder(manifest.parts)) {
			const lines = texts.get(part.file)!.split('\n').filter((line) => line.length > 0);
			const statement = loadStatement(part, manifest.parts);
			let created = 0;
			for (let i = 0; i < lines.length; i += batch) {
				// Each line is already JSON: splice the lines into the parameter
				// text instead of parsing and re-serialising every row.
				const { stats } = run(db, statement, `{"rows":[${lines.slice(i, i + batch).join(',')}]}`);
				created += (part.kind === 'node' ? stats.nodes_created : stats.relationships_created) ?? 0;
			}
			// A repeated key or a missing endpoint creates nothing and raises nothing.
			if (lines.length !== part.count || created !== part.count) {
				throw new HostError('host', `pack ${manifest.name}: ${part.file} has ${lines.length} rows and created ${created}, expected ${part.count}`);
			}
		}
		bookmark = db.commit() ?? null;
	} catch (err) {
		if (!isWasmTrap(err)) db.rollback();
		throw err;
	}
	return {
		opened: { url: pack.url, sha256: pack.sha256, manifest },
		pack: manifest.name,
		sha256: manifest.sha256,
		parts: manifest.parts.length,
		bytes: manifest.bytes,
		fetchMs,
		loadMs: now() - start,
		bookmark,
		nodes: count(db, 'MATCH (n) RETURN count(n) AS n'),
		relationships: count(db, 'MATCH ()-[r]->() RETURN count(r) AS n')
	};
}

function write({ store, statements, tx, bigint }: Ops['write']['args']): WriteResult {
	const db = writable(store);
	// Without one, each statement would commit by itself.
	if (!tx && !transactions.has(store)) throw new HostError('host', `store "${store}" has no transaction open`);
	const stats: Record<string, number> = {};
	let last: Envelope = { columns: [], rows: [], stats: {}, error: null };
	let elapsedMs = 0;
	if (tx) db.begin();
	try {
		for (const { cypher, params, rowsJson } of statements) {
			last = run(db, cypher, rowsJson === undefined ? encodeParams(params) : `{"rows":${rowsJson}}`, false, bigint);
			elapsedMs += last.elapsed_ms ?? 0;
			for (const [name, value] of Object.entries(last.stats)) stats[name] = (stats[name] ?? 0) + value;
		}
	} catch (err) {
		if (tx && !isWasmTrap(err)) db.rollback();
		throw err;
	}
	return { columns: last.columns, rows: last.rows, elapsedMs, stats, bookmark: tx ? (db.commit() ?? null) : null };
}

/** Use the same worker queue as Cypher. Only the host owns the borrowed db. */
async function routeDistances({ store, pairs, spatialWasmUrl, fetchTimeoutMs }: Ops['routeDistances']['args']): Promise<Ops['routeDistances']['result']> {
	const db = handle(store);
	if (!references.has(store)) throw new HostError('host', 'A routing snapshot requires a read-only store.');
	let router = routers.get(store);
	if (!router) {
		const { openSpatial } = await import('@johnymontana/spatially-relate');
		// The bridge and openSpatial share one WASM instance. Keep its memory
		// in the worker budget even after freeing the last snapshot.
		if (!spatialMemory) {
			const { default: init } = await import('@johnymontana/spatially-relate/bridge');
			const response = await fetch(spatialWasmUrl, { mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(fetchTimeoutMs) });
			spatialMemory = (await init({ module_or_path: response })).memory;
		}
		const spatial = await openSpatial({ db, ontology: false, spatialWasm: spatialWasmUrl });
		router = await spatial.router({ profile: 'car', weight: 'distance', 'any-component': true });
		routers.set(store, router);
	}
	return pairs.map((pair) => {
		const path = router.waypoints(pair);
		if (path.ok) return path.lengthM;
		if (path.reason === 'unreachable') return null;
		throw new HostError('host', `Could not route between junctions: ${path.reason}`);
	});
}

// (module (func (export "t") unreachable)): a real WebAssembly.RuntimeError for
// the recovery test, since the engine guards the inputs that would trap it.
const TRAP_MODULE = new Uint8Array([
	0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 116, 0, 0, 10, 5, 1, 3, 0, 0, 11
]);

function debug(action: Ops['debug']['args']['action']): null {
	if (action === 'crash') {
		// Thrown outside any handler, so it surfaces as the worker's `error` event.
		setTimeout(() => {
			throw new Error('simulated engine crash');
		}, 0);
	} else if (action === 'hang') {
		for (;;);
	} else {
		const instance = new WebAssembly.Instance(new WebAssembly.Module(TRAP_MODULE));
		(instance.exports.t as () => void)();
	}
	return null;
}

const handlers: { [K in OpName]: (args: Ops[K]['args']) => Ops[K]['result'] | Promise<Ops[K]['result']> } = {
	boot({ module }) {
		const start = now();
		// `initSync` rather than the default `init`: the page already compiled the
		// module, and leaving `init` unused keeps the bundler from emitting a
		// second copy of the 17 MB .wasm next to the worker script.
		memory = initSync({ module }).memory;
		return { initMs: now() - start };
	},
	fetch: fetchSource,
	open,
	seed,
	routeDistances,
	query({ store, cypher, params, readOnly, bigint, timeoutMs }) {
		const db = handle(store);
		if (!timeoutMs) return result(run(db, cypher, encodeParams(params), readOnly, bigint));
		db.setStatementTimeout(timeoutMs);
		try {
			return result(run(db, cypher, encodeParams(params), readOnly, bigint));
		} finally {
			db.setStatementTimeout(timeouts.get(store));
		}
	},
	export({ store, cypher, params, chunkSize, withCursor }) {
		const db = handle(store);
		const paramsJson = encodeParams(params);
		const execute = (text: string) => {
			const json = db.execute(text, paramsJson, { readOnly: true });
			const envelope = JSON.parse(json) as Envelope;
			if (envelope.error) throw new HostError('engine', envelope.error);
			return { json, columns: envelope.columns, rows: envelope.rows };
		};
		const rows = carriedRows(cypher, execute, (message) => new HostError('engine', message));
		const chunks: string[] = [];
		for (let i = 0; i < rows.length; i += chunkSize) chunks.push(`[${rows.slice(i, i + chunkSize).join(',')}]`);
		const cursor = withCursor && rows.length ? JSON.parse(rows.at(-1)!).cursor : undefined;
		return { rows: rows.length, chunks, cursor };
	},
	write,
	begin({ store }) {
		writable(store).begin();
		transactions.add(store);
		return null;
	},
	commit({ store }) {
		const bookmark = handle(store).commit() ?? null;
		transactions.delete(store);
		return { bookmark };
	},
	rollback({ store }) {
		handle(store).rollback();
		transactions.delete(store);
		return null;
	},
	checkpoint({ store }) {
		const { rows } = run(writable(store), 'CALL db.checkpoint()', null);
		if (rows[0]?.success !== true) throw new HostError('engine', 'checkpoint was not confirmed');
		return null;
	},
	close({ store }) {
		// `free()` checkpoints an OPFS store and releases its file handles. A store
		// whose opening failed may have no handle; closing it is then a no-op.
		routers.get(store)?.free();
		stores.get(store)?.free();
		for (const kept of [routers, stores, timeouts, references, transactions, downloads, bundles, packs]) kept.delete(store);
		return null;
	},
	stats({ store }) {
		const db = handle(store);
		return {
			nodes: count(db, 'MATCH (n) RETURN count(n) AS n'),
			relationships: count(db, 'MATCH ()-[r]->() RETURN count(r) AS n')
		};
	},
	memory: () => null,
	debug: ({ action }) => debug(action)
};

async function serve(request: Request): Promise<void> {
	let response: Response;
	try {
		if (trapped) throw new HostError('trap', trapped);
		const handler = handlers[request.op] as (args: unknown) => unknown;
		response = { id: request.id, ok: true, result: await handler(request.args), wasmBytes: wasmBytes() };
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		let kind: ErrorKind = err instanceof HostError ? err.kind : 'host';
		if (isWasmTrap(err)) {
			kind = 'trap';
			trapped = `engine trapped: ${message}`;
		}
		response = { id: request.id, ok: false, error: { kind, message }, wasmBytes: wasmBytes() };
	}
	scope.postMessage(response);
}

// One request at a time, in arrival order: handles are single-connection, and
// the coordinator's watchdog relies on replies coming back in order. Downloads
// touch no handle and run beside the queue.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
	if (event.data.op === 'fetch') void serve(event.data);
	else queue = queue.then(() => serve(event.data));
};
