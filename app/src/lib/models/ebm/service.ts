// The page side of the energy balance worker. Pages use `ebmService()` from ./index.

import type { FromWorker, Ops, ToWorker } from './protocol';

interface Call {
	id: number;
	op: keyof Ops;
	args: unknown;
	key: string | undefined;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

const superseded = () => new DOMException('superseded by a newer run', 'AbortError');

export class EbmService {
	private worker: Worker | null = null;
	private nextId = 1;
	private readonly sent = new Map<number, Call>();
	/** Per key: the call the worker has, and the newest one waiting for it to finish. */
	private readonly lanes = new Map<string, { busy: number; next: Call | null }>();

	constructor(
		private readonly spawn: () => Worker,
		private readonly module: () => { url: string; sha256: string }
	) {}

	/**
	 * Run one of the models. With a `key` the latest call wins: older calls with
	 * the same key reject with an `AbortError` (see `isAbort` in models/fair),
	 * and at most one of them is in the worker, so a slider cannot pile up work.
	 */
	run<K extends keyof Ops>(op: K, args: Ops[K]['args'], key?: string): Promise<Ops[K]['result']> {
		return new Promise<Ops[K]['result']>((resolve, reject) => {
			const call: Call = { id: this.nextId++, op, args, key, resolve: resolve as (value: unknown) => void, reject };
			const lane = key === undefined ? undefined : this.lanes.get(key);
			if (!lane) return this.send(call);
			lane.next?.reject(superseded());
			lane.next = call;
			// Nobody wants the one in the worker any more; its answer is dropped.
			this.sent.get(lane.busy)?.reject(superseded());
		});
	}

	/** Stop the worker and reject what is waiting. The next call starts a new one. */
	dispose(reason = 'the energy balance worker was stopped'): void {
		this.worker?.terminate();
		this.worker = null;
		const waiting = [...this.sent.values(), ...[...this.lanes.values()].flatMap(({ next }) => next ?? [])];
		this.sent.clear();
		this.lanes.clear();
		for (const call of waiting) call.reject(new Error(reason));
	}

	private send(call: Call): void {
		const worker = this.start();
		try {
			worker.postMessage({ type: 'call', id: call.id, op: call.op, args: call.args } satisfies ToWorker);
		} catch (err) {
			// An argument that cannot be cloned, such as a Svelte `$state` proxy.
			if (call.key !== undefined) this.lanes.delete(call.key);
			return call.reject(err as Error);
		}
		this.sent.set(call.id, call);
		if (call.key !== undefined) this.lanes.set(call.key, { busy: call.id, next: null });
	}

	private receive(data: FromWorker): void {
		const call = this.sent.get(data.id);
		if (!call) return;
		this.sent.delete(data.id);
		if (data.ok) call.resolve(data.result);
		else call.reject(new Error(data.message));
		if (!data.ok && data.fatal) return this.dispose(data.message);
		if (call.key === undefined) return;
		const next = this.lanes.get(call.key)?.next;
		this.lanes.delete(call.key);
		if (next) this.send(next);
	}

	private start(): Worker {
		if (this.worker) return this.worker;
		const { url, sha256 } = this.module();
		const worker = this.spawn();
		worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
		worker.onerror = (event) => {
			event.preventDefault();
			this.dispose(`the energy balance worker failed: ${event.message || 'unknown error'}`);
		};
		this.worker = worker;
		worker.postMessage({ type: 'init', url, sha256 } satisfies ToWorker);
		return worker;
	}
}
