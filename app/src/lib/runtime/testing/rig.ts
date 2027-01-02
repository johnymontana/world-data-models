// A browser small enough for Vitest, so that the order of events is chosen by
// the test and not by luck. The engine and the store host are the real ones,
// running in Node; what is faked is what surrounds them:
//
// - a Worker that hands the host one message at a time, and can be held before
//   any of them, crashed or terminated;
// - OPFS, as in-memory stores that outlive a worker and have one opener each;
// - Web Locks, BroadcastChannel and localStorage, shared by the tabs of a test;
// - fetch, from a table of files.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { RelateDb } from '@relate/relate-wasm';
import { vi } from 'vitest';
import { Constellation } from '../constellation';
import type { Request, Response as Reply } from '../protocol';
import type { ConstellationOptions } from '../types';

export const ORIGIN = 'https://app.test';
const wasm = readFileSync(createRequire(import.meta.url).resolve('@relate/relate-wasm/relate_bg.wasm'));

/** What `fetch` answers, by URL. A function is called for each request. */
export const files = new Map<string, string | Uint8Array<ArrayBuffer> | (() => Response | Promise<Response>)>();
export const requests: string[] = [];

interface Hold {
	matches: (request: Request, worker: FakeWorker) => boolean;
	reached: () => void;
	open: Promise<void>;
}
let holds: Hold[] = [];

/** Stop the first matching message on its way to a host. `reached` settles when it is there; `release` lets it go on. */
export function hold(matches: Hold['matches']): { reached: Promise<void>; release: () => void } {
	let release!: () => void;
	let reached!: () => void;
	const open = new Promise<void>((resolve) => (release = resolve));
	const there = new Promise<void>((resolve) => (reached = resolve));
	holds.push({ matches, reached, open });
	return { reached: there, release };
}

// ---- OPFS ------------------------------------------------------------------

const disk = new Map<string, { db: RelateDb; opener: FakeWorker | null }>();

async function openDurable(uri: string): Promise<RelateDb> {
	// The fake worker adds its number to the name: the host does not say who it is.
	const [name, number] = uri.replace('opfs://', '').split('#') as [string, string];
	const entry = disk.get(name) ?? { db: new RelateDb(), opener: null };
	disk.set(name, entry);
	if (entry.opener) throw new Error(`storage locked: opfs://${name}`);
	entry.opener = workers[Number(number)]!;
	return new Proxy(entry.db, {
		get(db, key) {
			if (key === 'free') return () => (entry.opener = null);
			const value = Reflect.get(db, key, db) as unknown;
			return typeof value === 'function' ? value.bind(db) : value;
		}
	});
}

const domError = (name: string) => new DOMException(name, name);

/** What the page sees of that disk: the engine's directory, with one directory per store. */
const storage = {
	getDirectory: async () => ({
		getDirectoryHandle: async (directory: string) => {
			if (directory !== 'relate' || disk.size === 0) throw domError('NotFoundError');
			return {
				getDirectoryHandle: async (name: string) => {
					if (!disk.has(name)) throw domError('NotFoundError');
				},
				removeEntry: async (name: string) => {
					const entry = disk.get(name);
					if (!entry) throw domError('NotFoundError');
					if (entry.opener) throw domError('NoModificationAllowedError');
					disk.delete(name);
				}
			};
		}
	})
};

/** The names of the stores on disk. */
export const onDisk = () => [...disk.keys()].sort();

// ---- workers ---------------------------------------------------------------

export const workers: FakeWorker[] = [];
let loading: Promise<unknown> = Promise.resolve();

export class FakeWorker {
	onmessage: ((event: { data: Reply }) => void) | null = null;
	onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminated = false;
	readonly served: string[] = [];
	/** Simulate growth on the next reply and keep it for this worker's lifetime. */
	minimumWasmBytes = 0;
	private readonly number = workers.length;
	private readonly replies = new Map<number, () => void>();
	private readonly scope: { onmessage: ((event: { data: Request }) => void) | null; postMessage: (reply: Reply) => void; performance: Performance; crypto: Crypto };
	private line: Promise<unknown>;

	constructor(readonly id: string) {
		workers.push(this);
		this.scope = {
			// The engine's glue looks for these on `self`.
			performance,
			crypto,
			onmessage: null,
			postMessage: (reply) => {
				const data = structuredClone(reply);
				data.wasmBytes = Math.max(data.wasmBytes, this.minimumWasmBytes);
				setTimeout(() => {
					this.replies.get(reply.id)?.();
					if (!this.terminated) this.onmessage?.({ data });
				});
			}
		};
		// Each worker gets a host module of its own, loaded while `self` is its scope.
		this.line = loading = loading.then(async () => {
			vi.resetModules();
			vi.stubGlobal('self', this.scope);
			await import('../host.worker');
		});
	}

	postMessage(message: Request): void {
		const request = structuredClone(message);
		if (request.op === 'open' && request.args.spec.kind === 'opfs') request.args.spec.opfsName += `#${this.number}`;
		const deliver = async () => {
			const stop = holds.find((h) => h.matches(request, this));
			if (stop) {
				holds = holds.filter((h) => h !== stop);
				stop.reached();
				await stop.open;
			}
			if (this.terminated) return;
			const replied = new Promise<void>((resolve) => this.replies.set(request.id, resolve));
			this.served.push(request.op);
			this.scope.onmessage!({ data: request });
			// A download runs beside the queue.
			if ((request.op as string) !== 'fetch') await replied;
		};
		this.line = this.line.then(deliver);
	}

	terminate(): void {
		this.terminated = true;
		for (const entry of disk.values()) {
			if (entry.opener !== this) continue;
			try {
				entry.db.rollback();
			} catch {
				// No transaction was open.
			}
			entry.opener = null;
		}
	}

	crash(message = 'boom'): void {
		this.onerror?.({ message, preventDefault() {} });
	}
}

/** The live worker with an id. */
export const worker = (id: string): FakeWorker => workers.filter((w) => w.id === id && !w.terminated).at(-1)!;

// ---- locks and channels ----------------------------------------------------

class FakeLocks {
	private readonly held = new Set<string>();
	private readonly queues = new Map<string, { grant: () => void }[]>();

	async request(name: string, options: LockOptions, callback: (lock: { name: string } | null) => unknown): Promise<unknown> {
		await Promise.resolve();
		const queue = this.queues.get(name) ?? [];
		this.queues.set(name, queue);
		if (this.held.has(name)) {
			if (options.ifAvailable) return callback(null);
			await new Promise<void>((resolve, reject) => {
				const entry = { grant: resolve };
				queue.push(entry);
				const leave = () => {
					const at = queue.indexOf(entry);
					if (at >= 0) queue.splice(at, 1);
					reject(options.signal?.reason);
				};
				if (options.signal?.aborted) leave();
				options.signal?.addEventListener('abort', leave);
			});
		}
		this.held.add(name);
		try {
			return await callback({ name });
		} finally {
			// Releasing is a message to another process.
			await new Promise((resolve) => setTimeout(resolve, 5));
			// Passed straight to the next in line: nobody can slip in between.
			const next = queue.shift();
			if (next) next.grant();
			else this.held.delete(name);
		}
	}
}

/** What `localStorage` holds. */
export const kept = new Map<string, string>();

let channels: FakeChannel[] = [];

class FakeChannel {
	onmessage: ((event: { data: unknown }) => void) | null = null;
	constructor(readonly name: string) {
		channels.push(this);
	}
	postMessage(data: unknown): void {
		for (const other of channels) if (other !== this && other.name === this.name) queueMicrotask(() => other.onmessage?.({ data }));
	}
	close(): void {
		channels = channels.filter((c) => c !== this);
	}
}

// ---- the tabs of a test ----------------------------------------------------

let tabs: Constellation[] = [];

/** Call before each test. */
export function reset(): void {
	for (const tab of tabs) tab.dispose();
	tabs = [];
	holds = [];
	workers.length = 0;
	disk.clear();
	kept.clear();
	channels = [];
	requests.length = 0;
	files.clear();
	files.set(`${ORIGIN}/engine.wasm`, () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } }));
	vi.spyOn(RelateDb, 'open').mockImplementation(openDurable);
	vi.stubGlobal('location', { href: `${ORIGIN}/` });
	vi.stubGlobal('navigator', { locks: new FakeLocks(), storage });
	vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
	vi.stubGlobal('BroadcastChannel', FakeChannel);
	vi.stubGlobal('fetch', async (input: string | URL) => {
		const url = String(input);
		requests.push(url);
		const file = files.get(url);
		if (typeof file === 'function') return file();
		return file === undefined ? new Response('not found', { status: 404 }) : new Response(file);
	});
}

/** A coordinator, as one tab has it. Tabs share OPFS, locks and files. */
export function tab(options: Partial<ConstellationOptions> = {}): Constellation {
	const constellation = new Constellation({
		spawn: (id) => new FakeWorker(id) as unknown as Worker,
		wasmUrl: `${ORIGIN}/engine.wasm`,
		stores: [],
		...options
	});
	tabs.push(constellation);
	return constellation;
}

export const status = (c: Constellation, store: string) => c.snapshot().stores.find((s) => s.name === store)?.status;
export const until = (condition: () => boolean) => vi.waitFor(() => { if (!condition()) throw new Error('not yet'); }, { timeout: 15_000, interval: 5 });

/** Fail instead of waiting for a promise that never settles. */
export function soon<T>(promise: Promise<T>, ms = 10_000): Promise<T> {
	return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms))]);
}
