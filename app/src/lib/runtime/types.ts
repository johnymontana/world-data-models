// The coordinator's public vocabulary: what a store is, what state it can be
// in, and what the page is told about it.

import type { EngineOptions, Params, SeedReport, StoreKind } from './protocol';

/** Where a store's contents come from when it is opened empty. */
export type StoreSource =
	| { type: 'pack'; url: string }
	/** Refused without `sha256`. `placeholder` is what the bundle's build report says of its pack. */
	| { type: 'bundle'; url: string; sha256?: string; placeholder?: boolean; report?: import('../packs/usage').OpenedPack }
	| { type: 'fork'; from: string };

export interface StoreSpec {
	name: string;
	kind: StoreKind;
	/** The id of the worker that hosts it. Stores that share an id share memory and fate. */
	worker: string;
	/** Soft limit for the whole worker. The smallest explicit limit wins. */
	memoryBudgetBytes?: number;
	source?: StoreSource;
	/** Engine preview features, comma separated (for example `ontology`). */
	preview?: string;
	/**
	 * Whether opening a durable store may create its files. By default it does.
	 * - `never`: a store without files becomes `absent` and is forgotten, its name free.
	 * - `now`: created if this tab can have the name at once. A store that had to
	 *   be waited for is not: whoever had it may have deleted it since.
	 */
	create?: 'now' | 'never';
}

/** `absent`: a durable store that has no files and was not to be created (`StoreSpec.create`). */
export type StoreStatus = 'absent' | 'opening' | 'seeding' | 'ready' | 'owned-elsewhere' | 'failed' | 'lost' | 'closed';

export interface StoreInfo extends StoreSpec {
	status: StoreStatus;
	/** Why the store is in this state, in words for the UI. */
	detail: string;
	nodes: number | null;
	relationships: number | null;
	/** The last commit's bookmark this session. */
	bookmark: string | null;
	/** Bumped each time the store is reopened; an in-memory store restarts its bookmarks. */
	epoch: number;
	openMs: number | null;
	seed: SeedReport | null;
	/**
	 * True if the manifest behind the contents says they are placeholder content:
	 * the interface must say so. `'unknown'` if a durable store was filled from a
	 * pack and no record of its mark is left: treat it as a placeholder too.
	 */
	placeholder?: boolean | 'unknown';
}

export type WorkerStatus = 'starting' | 'ready' | 'restarting' | 'failed';

export interface WorkerInfo {
	id: string;
	status: WorkerStatus;
	/** Combined Relate and spatial linear memory, shared by all stores in this worker. */
	wasmBytes: number;
	memoryBudgetBytes: number;
	/** Completion time in milliseconds since the Unix epoch, and elapsed time. */
	lastMemoryReplacement: number | null;
	replacementMs: number | null;
	restarts: number;
	initMs: number | null;
	lastFailure: string | null;
}

export interface LogEntry {
	at: number;
	level: 'info' | 'warn' | 'error';
	message: string;
}

export interface ConstellationState {
	stores: StoreInfo[];
	workers: WorkerInfo[];
	log: LogEntry[];
	/** Time to fetch and compile the engine once for all workers; null until done. */
	engineCompileMs: number | null;
}

export interface TransferRequest {
	from: string;
	/** A read returning the rows to move. With `pageSize` it must use `$skip` and `$limit`. */
	read: string;
	params?: Params;
	to: string;
	/** A write that binds `$rows`, for example `UNWIND $rows AS row MERGE …`. */
	write: string;
	/** Rows per write statement; 5,000 by default. */
	chunkSize?: number;
	/** Read in pages of this many rows instead of one result. */
	pageSize?: number;
}

export interface TransferReport {
	rows: number;
	chunks: number;
	readMs: number;
	writeMs: number;
	bookmark: string | null;
}

export interface ConstellationOptions {
	/** Start a store-host worker. The only bundler-specific piece, so it is injected. */
	spawn: (workerId: string) => Worker;
	/** URL of the engine's `.wasm`, served from the app's own origin. */
	wasmUrl: string;
	stores: StoreSpec[];
	/** Workers that scenario forks are spread over. */
	scenarioWorkers?: string[];
	/** How long a worker may take over one call before it is declared dead. */
	callTimeoutMs?: number;
	/** How long the engine lets one statement run. Must be below `callTimeoutMs`. */
	statementTimeoutMs?: number;
	/** How long one file of a pack or a bundle may take to download. */
	fetchTimeoutMs?: number;
	/** Default soft budget for a worker with no explicit budget on its stores. */
	memoryBudgetBytes?: number;
	/** Engine knobs applied to every store. Defaults to a 64 MiB single-value limit. */
	engineOptions?: EngineOptions;
}
