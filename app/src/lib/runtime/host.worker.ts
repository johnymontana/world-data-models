// A store host: a dedicated worker that owns one WebAssembly engine instance
// and the Relate handles opened in it. All handles in one instance share one
// linear memory that never shrinks, and a trap kills every one of them, so the
// coordinator decides which stores share a host and replaces the whole worker
// to recover or to give memory back.

import { initSync, RelateDb } from '@relate/relate-wasm';
import { parseEnvelope } from '@relate/relate-wasm/envelope.js';
import { isWasmTrap } from '@relate/relate-wasm/trap.js';
import { checkManifest, constraintStatement, loadOrder, loadStatement } from './pack';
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
/** Each store's standing statement bound, restored after a per-query override. */
const timeouts = new Map<string, number>();
let memory: WebAssembly.Memory | null = null;
/** Set by the first trap: nothing in this instance can be trusted afterwards. */
let trapped: string | null = null;

const wasmBytes = () => memory?.buffer.byteLength ?? 0;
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
	return JSON.stringify(params, (_key, value) =>
		typeof value === 'bigint' ? (rawJson ? rawJson(value.toString()) : Number(value)) : value
	);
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

async function sha256Hex(text: string | ArrayBuffer): Promise<string> {
	const data = typeof text === 'string' ? new TextEncoder().encode(text) : text;
	const digest = await crypto.subtle.digest('SHA-256', data);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchChecked(url: string): Promise<globalThis.Response> {
	const response = await fetch(url);
	if (!response.ok) throw new HostError('host', `${url}: HTTP ${response.status}`);
	return response;
}

async function open({ store, spec, statementTimeoutMs, engineOptions }: Ops['open']['args']): Promise<Ops['open']['result']> {
	if (stores.has(store)) throw new HostError('host', `store "${store}" is already open`);
	const start = now();
	let db: RelateDb;
	if (spec.kind === 'memory') {
		db = new RelateDb(false, spec.preview, engineOptions);
	} else if (spec.kind === 'opfs') {
		db = await RelateDb.open(`opfs://${spec.opfsName}`, false, spec.preview, engineOptions);
	} else {
		const bytes = await (await fetchChecked(spec.url)).arrayBuffer();
		if (spec.sha256 && (await sha256Hex(bytes)) !== spec.sha256) {
			throw new HostError('host', `${spec.url}: checksum mismatch`);
		}
		db = RelateDb.openBundle(new Uint8Array(bytes), spec.preview, engineOptions);
	}
	// A statement that runs away is ended by the engine, which keeps the store
	// usable. Cancellation by flag would need cross-origin isolation.
	db.setStatementTimeout(statementTimeoutMs);
	stores.set(store, db);
	timeouts.set(store, statementTimeoutMs);
	return { openMs: now() - start };
}

async function seed({ store, manifestUrl, batch }: Ops['seed']['args']): Promise<SeedReport> {
	const db = handle(store);
	const manifest = checkManifest(await (await fetchChecked(manifestUrl)).json());
	let fetchMs = 0;
	let loadMs = 0;
	let bookmark: string | null = null;
	for (const part of loadOrder(manifest.parts)) {
		let start = now();
		const text = await (await fetchChecked(new URL(part.file, manifestUrl).href)).text();
		if ((await sha256Hex(text)) !== part.sha256) {
			throw new HostError('host', `pack ${manifest.name}: ${part.file} does not match its checksum`);
		}
		fetchMs += now() - start;

		start = now();
		const lines = text.split('\n').filter((line) => line.length > 0);
		if (lines.length !== part.count) {
			throw new HostError('host', `pack ${manifest.name}: ${part.file} has ${lines.length} rows, expected ${part.count}`);
		}
		if (part.kind === 'node') run(db, constraintStatement(part), null);
		const statement = loadStatement(part);
		db.begin();
		try {
			for (let i = 0; i < lines.length; i += batch) {
				// Each line is already JSON: splice the lines into the parameter
				// text instead of parsing and re-serialising every row.
				run(db, statement, `{"rows":[${lines.slice(i, i + batch).join(',')}]}`);
			}
			bookmark = db.commit() ?? bookmark;
		} catch (err) {
			if (!isWasmTrap(err)) db.rollback();
			throw err;
		}
		loadMs += now() - start;
	}
	return {
		pack: manifest.name,
		sha256: manifest.sha256,
		parts: manifest.parts.length,
		bytes: manifest.bytes,
		fetchMs,
		loadMs,
		bookmark,
		nodes: count(db, 'MATCH (n) RETURN count(n) AS n'),
		relationships: count(db, 'MATCH ()-[r]->() RETURN count(r) AS n')
	};
}

function write({ store, statements, tx }: Ops['write']['args']): WriteResult {
	const db = handle(store);
	const stats: Record<string, number> = {};
	let last: Envelope = { columns: [], rows: [], stats: {}, error: null };
	let elapsedMs = 0;
	if (tx) db.begin();
	try {
		for (const { cypher, params } of statements) {
			last = run(db, cypher, encodeParams(params));
			elapsedMs += last.elapsed_ms ?? 0;
			for (const [name, value] of Object.entries(last.stats)) stats[name] = (stats[name] ?? 0) + value;
		}
	} catch (err) {
		if (tx && !isWasmTrap(err)) db.rollback();
		throw err;
	}
	return { columns: last.columns, rows: last.rows, elapsedMs, stats, bookmark: tx ? (db.commit() ?? null) : null };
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
	open,
	seed,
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
	write,
	begin({ store }) {
		handle(store).begin();
		return null;
	},
	commit({ store }) {
		return { bookmark: handle(store).commit() ?? null };
	},
	rollback({ store }) {
		handle(store).rollback();
		return null;
	},
	close({ store }) {
		// `free()` checkpoints an OPFS store and releases its file handles.
		handle(store).free();
		stores.delete(store);
		timeouts.delete(store);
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
// the coordinator's watchdog relies on replies coming back in order.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
	queue = queue.then(() => serve(event.data));
};
