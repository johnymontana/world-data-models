// The message contract between the coordinator (page thread) and a store host
// (dedicated worker). Hand-rolled rather than Comlink: the coordinator needs
// per-call timeouts, a memory reading on every reply and an explicit "this
// worker is dead" signal, and a proxy layer hides exactly those.

/** How the coordinator classifies a store. */
export type StoreKind = 'bundle-readonly' | 'memory' | 'opfs';

/** What a host is asked to open. */
export type OpenSpec =
	| { kind: 'memory'; preview?: string }
	| { kind: 'opfs'; opfsName: string; preview?: string }
	/** A `.rl` file, read-only by construction. `fetch` must have brought it in first. */
	| { kind: 'bundle'; preview?: string };

/** What a host downloads, and verifies, before a store needs it. */
export type FetchSource = { type: 'pack'; manifestUrl: string } | { type: 'bundle'; url: string; sha256: string };

/** Engine knobs fixed when a handle is opened. Sizes are in bytes. */
export interface EngineOptions {
	/**
	 * The largest single value one statement may build. The engine's default is
	 * 256 MB, and a statement refused at that size has already grown the
	 * worker's memory by about half a gigabyte for good.
	 */
	expressionMemoryLimit?: number;
	maxTraversalDepth?: number;
	safeMode?: boolean;
}

export type Row = Record<string, unknown>;
/**
 * Plain data: it crosses `postMessage`, then reaches the engine as JSON text.
 * A `bigint` arrives exactly. A whole `number` arrives as INTEGER, because
 * JavaScript cannot tell 2.0 from 2: write `toFloat($x)` where a property must
 * be FLOAT. NaN and infinities have no JSON form and are refused.
 */
export type Params = Record<string, unknown>;

export interface QueryResult {
	columns: string[];
	rows: Row[];
	/** The engine's own timing for the statement. */
	elapsedMs: number;
}

export interface WriteResult extends QueryResult {
	/** Engine counters such as `nodes_created`, summed over the statements. */
	stats: Record<string, number>;
	/** `relate:<n>`, or null when nothing was committed or a transaction is still open. */
	bookmark: string | null;
}

export interface StoreStats {
	nodes: number;
	relationships: number;
}

export interface SeedReport extends StoreStats {
	/** The terms that applied when these parts were read. */
	opened?: import('../packs/usage').OpenedPack;
	pack: string;
	sha256: string;
	parts: number;
	bytes: number;
	fetchMs: number;
	loadMs: number;
	bookmark: string | null;
}

export interface Statement {
	cypher: string;
	params?: Params;
	/** A JSON array of rows, from `export`, bound as `$rows` without being parsed. */
	rowsJson?: string;
}

/** Every operation a host serves: its arguments and its result. */
export interface Ops {
	/** Instantiate the engine. The module is compiled once on the page and shared. */
	boot: { args: { module: WebAssembly.Module }; result: { initMs: number } };
	open: {
		/** With `reference`, the host itself refuses every write but the store's own seeding. */
		args: { store: string; spec: OpenSpec; reference: boolean; statementTimeoutMs: number; engineOptions: EngineOptions };
		result: { openMs: number };
	};
	/**
	 * Download and verify what a store opens from, and keep it for `open` or
	 * `seed`. Served beside the queue, so a slow download holds up no other store.
	 */
	fetch: { args: { store: string; source: FetchSource; timeoutMs: number }; result: { placeholder: boolean } };
	/** Load the fetched pack into an empty store, as one transaction. */
	seed: { args: { store: string; batch: number }; result: SeedReport };
	/** Driving distances in metres between junction keys, null where no path exists. */
	routeDistances: {
		args: { store: string; pairs: readonly (readonly [string, string])[]; spatialWasmUrl: string; fetchTimeoutMs: number };
		result: (number | null)[];
	};
	query: {
		/** `timeoutMs` bounds this statement only; the store's own bound applies otherwise. */
		args: { store: string; cypher: string; params?: Params; readOnly: boolean; bigint?: boolean; timeoutMs?: number };
		result: QueryResult;
	};
	/**
	 * A read whose rows are to be written to another store: JSON text in chunks,
	 * exactly as the engine wrote it. Refuses values whose type JSON would lose.
	 */
	export: {
		args: { store: string; cypher: string; params?: Params; chunkSize: number; withCursor?: boolean };
		result: { rows: number; chunks: string[]; cursor?: number };
	};
	/**
	 * Run statements; with `tx` they are one transaction and the reply carries its
	 * bookmark. Without it a transaction must be open.
	 */
	write: { args: { store: string; statements: Statement[]; tx: boolean; bigint?: boolean }; result: WriteResult };
	begin: { args: { store: string }; result: null };
	commit: { args: { store: string }; result: { bookmark: string | null } };
	rollback: { args: { store: string }; result: null };
	/** Only after a confirmed commit. The engine refuses this inside a transaction. */
	checkpoint: { args: { store: string }; result: null };
	close: { args: { store: string }; result: null };
	stats: { args: { store: string }; result: StoreStats };
	memory: { args: Record<string, never>; result: null };
	/** Failure injection for the recovery path: never called by features. */
	debug: { args: { action: 'crash' | 'hang' | 'trap' }; result: null };
}

export type OpName = keyof Ops;

export type Request = { [K in OpName]: { id: number; op: K; args: Ops[K]['args'] } }[OpName];

/**
 * - `engine`: the statement failed (the envelope's `error`), or a value in it
 *   cannot be carried; the store is fine, and trying again will not help.
 * - `host`: the host refused or failed outside the engine; the worker is fine.
 * - `trap`: the WebAssembly instance is dead; the worker must be replaced.
 * - `timeout`, `worker-died`: raised on the page, never sent by a host.
 */
export type ErrorKind = 'engine' | 'host' | 'trap' | 'timeout' | 'worker-died';

export type Response =
	| { id: number; ok: true; result: unknown; wasmBytes: number }
	| { id: number; ok: false; error: { kind: ErrorKind; message: string }; wasmBytes: number };

export class RuntimeError extends Error {
	constructor(
		readonly kind: ErrorKind | 'unavailable' | 'read-only' | 'outcome-unknown',
		message: string
	) {
		super(message);
		this.name = 'RuntimeError';
	}
}
