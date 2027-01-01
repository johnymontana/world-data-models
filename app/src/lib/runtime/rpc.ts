// The page side of one store host: typed calls over postMessage, with a
// watchdog that turns silence into a failure the coordinator can act on.

import { RuntimeError, type OpName, type Ops, type Request, type Response } from './protocol';

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: RuntimeError) => void;
	/** Null for a call the host serves beside its queue: it can wait on the network without holding anything up. */
	timeoutMs: number | null;
}

export interface LinkEvents {
	/** The worker is unusable (trap, crash, hang). Called once. */
	onDead: (error: RuntimeError) => void;
	/** The size of the worker's wasm linear memory, reported with every reply. */
	onMemory: (bytes: number) => void;
}

export class WorkerLink {
	private nextId = 1;
	/** Insertion order is request order, and the host replies in that order. */
	private readonly pending = new Map<number, Pending>();
	private watchdog: ReturnType<typeof setTimeout> | undefined;
	private dead: RuntimeError | null = null;

	constructor(
		private readonly worker: Worker,
		private readonly events: LinkEvents
	) {
		worker.onmessage = (event: MessageEvent<Response>) => this.receive(event.data);
		// An uncaught error in the worker: assume the engine instance is gone.
		worker.onerror = (event) => {
			event.preventDefault();
			this.fail(new RuntimeError('worker-died', `worker error: ${event.message || 'unknown'}`));
		};
		worker.onmessageerror = () => this.fail(new RuntimeError('worker-died', 'worker sent an unreadable message'));
	}

	call<K extends OpName>(op: K, args: Ops[K]['args'], timeoutMs: number): Promise<Ops[K]['result']> {
		if (this.dead) return Promise.reject(this.dead);
		const id = this.nextId++;
		try {
			this.worker.postMessage({ id, op, args } as Request);
		} catch (err) {
			// Nothing was sent, so nothing may be left waiting: the watchdog would
			// time it, and kill a healthy worker.
			const why = err instanceof Error ? err.message : String(err);
			return Promise.reject(new RuntimeError('engine', `the parameters cannot be sent to a worker; pass plain objects ($state.snapshot for Svelte state): ${why}`));
		}
		const reply = new Promise<Ops[K]['result']>((resolve, reject) => {
			const idle = this.head() === undefined;
			this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timeoutMs: op === 'fetch' ? null : timeoutMs });
			if (idle) this.arm();
		});
		// Only a commit that was actually posted can have an unknown outcome.
		if (op !== 'commit') return reply;
		return reply.catch((error: RuntimeError) => {
			if (error.kind === 'worker-died' || error.kind === 'trap' || error.kind === 'timeout') {
				throw new RuntimeError('outcome-unknown', `Commit outcome unknown. The rows may or may not be in the target store. ${error.message}`);
			}
			throw error;
		});
	}

	/** Stop the worker and reject whatever is still waiting. */
	dispose(reason = 'worker stopped'): void {
		this.dead ??= new RuntimeError('worker-died', reason);
		clearTimeout(this.watchdog);
		this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
		this.worker.terminate();
		for (const call of this.pending.values()) call.reject(this.dead);
		this.pending.clear();
	}

	/** The time allowed for the oldest queued call, or undefined when none waits. */
	private head(): number | undefined {
		for (const { timeoutMs } of this.pending.values()) if (timeoutMs !== null) return timeoutMs;
		return undefined;
	}

	// The host serves queued requests one at a time, so only the oldest can be
	// running: time that one, and start the clock for the next when it ends.
	private arm(): void {
		clearTimeout(this.watchdog);
		const timeoutMs = this.head();
		if (timeoutMs === undefined) return;
		this.watchdog = setTimeout(() => this.fail(new RuntimeError('timeout', `worker did not answer within ${timeoutMs} ms`)), timeoutMs);
	}

	private receive(message: Response): void {
		const call = this.pending.get(message.id);
		if (!call) return;
		this.pending.delete(message.id);
		// A reply from beside the queue says nothing about the call being timed.
		if (call.timeoutMs !== null) this.arm();
		this.events.onMemory(message.wasmBytes);
		if (message.ok) return call.resolve(message.result);
		const error = new RuntimeError(message.error.kind, message.error.message);
		call.reject(error);
		if (message.error.kind === 'trap') this.fail(error);
	}

	private fail(error: RuntimeError): void {
		if (this.dead) return;
		this.dead = error;
		this.dispose();
		this.events.onDead(error);
	}
}
