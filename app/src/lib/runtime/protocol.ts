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
	/** A fetched `.rl` file, read-only by construction. */
	| { kind: 'bundle'; url: string; sha256?: string; preview?: string };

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
}

/** Every operation a host serves: its arguments and its result. */
export interface Ops {
	/** Instantiate the engine. The module is compiled once on the page and shared. */
	boot: { args: { module: WebAssembly.Module }; result: { initMs: number } };
	open: {
		args: { store: string; spec: OpenSpec; statementTimeoutMs: number; engineOptions: EngineOptions };
		result: { openMs: number };
	};
	seed: { args: { store: string; manifestUrl: string; batch: number }; result: SeedReport };
	query: {
		/** `timeoutMs` bounds this statement only; the store's own bound applies otherwise. */
		args: { store: string; cypher: string; params?: Params; readOnly: boolean; bigint?: boolean; timeoutMs?: number };
		result: QueryResult;
	};
	/** Run statements; with `tx` they are one transaction and the reply carries its bookmark. */
	write: { args: { store: string; statements: Statement[]; tx: boolean }; result: WriteResult };
	begin: { args: { store: string }; result: null };
	commit: { args: { store: string }; result: { bookmark: string | null } };
	rollback: { args: { store: string }; result: null };
	close: { args: { store: string }; result: null };
	stats: { args: { store: string }; result: StoreStats };
	memory: { args: Record<string, never>; result: null };
	/** Failure injection for the recovery path: never called by features. */
	debug: { args: { action: 'crash' | 'hang' | 'trap' }; result: null };
}

export type OpName = keyof Ops;

export type Request = { [K in OpName]: { id: number; op: K; args: Ops[K]['args'] } }[OpName];

/**
 * - `engine`: the statement failed (the envelope's `error`); the store is fine.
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
		readonly kind: ErrorKind | 'unavailable' | 'read-only',
		message: string
	) {
		super(message);
		this.name = 'RuntimeError';
	}
}
