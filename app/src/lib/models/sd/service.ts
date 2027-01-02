import type { SystemGraph } from './types';

export interface SdRun {
	names: string[];
	/** Row i holds the values at start + i * step in names order, including the stop year. */
	values: Float64Array<ArrayBuffer>;
}

interface RunRequest {
	type: 'run';
	graph: SystemGraph;
	levers?: Record<string, number>;
}

export type ToWorker = { type: 'init'; url: string; sha256: string } | RunRequest;
export type FromWorker = { ok: true; result: SdRun } | { ok: false; message: string; fatal: boolean };

interface Call {
	request: RunRequest;
	resolve: (result: SdRun) => void;
	reject: (error: Error) => void;
}

/** At most one request in the worker and one waiting for it. */
export class SdService {
	private worker?: Worker;
	private running?: Call;
	private waiting?: Call;

	constructor(
		private readonly spawn: () => Worker,
		private readonly module: () => { url: string; sha256: string }
	) {}

	/** Newer runs replace older ones, which reject with an AbortError. */
	run(graph: SystemGraph, levers?: Record<string, number>): Promise<SdRun> {
		return new Promise((resolve, reject) => {
			const request: RunRequest = { type: 'run', graph, levers };
			if (!this.running) return this.send({ request, resolve, reject });
			// Keep the snapshot the caller requested even if it edits the graph again.
			const queued = structuredClone(request);
			(this.waiting ?? this.running).reject(new DOMException('superseded by a newer run', 'AbortError'));
			this.waiting = { request: queued, resolve, reject };
		});
	}

	/** Stop this worker. A later request will start a new one. */
	dispose(reason = 'the system dynamics worker was stopped'): void {
		this.worker?.terminate();
		this.worker = undefined;
		this.running?.reject(new Error(reason));
		this.waiting?.reject(new Error(reason));
		this.running = this.waiting = undefined;
	}

	private send(call: Call): void {
		this.running = call;
		try {
			const worker = this.worker ?? this.start();
			worker.postMessage(call.request);
		} catch (err) {
			this.dispose(err instanceof Error ? err.message : String(err));
		}
	}

	private start(): Worker {
		const { url, sha256 } = this.module();
		const worker = this.spawn();
		this.worker = worker;
		worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
			if (this.worker !== worker || !this.running) return;
			if (!data.ok && data.fatal) return this.dispose(data.message);
			const { running, waiting } = this;
			this.running = this.waiting = undefined;
			// A superseded call was already rejected. Drop its answer.
			if (waiting) return this.send(waiting);
			if (data.ok) running.resolve(data.result);
			else running.reject(new Error(data.message));
		};
		worker.onerror = (event) => {
			event.preventDefault();
			if (this.worker === worker) this.dispose(event.message || 'the system dynamics worker failed');
		};
		worker.onmessageerror = () => {
			if (this.worker === worker) this.dispose('could not read the system dynamics result');
		};
		worker.postMessage({ type: 'init', url, sha256 } satisfies ToWorker);
		return worker;
	}
}
