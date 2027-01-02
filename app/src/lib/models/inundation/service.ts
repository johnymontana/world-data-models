// The page side of the inundation worker. Pages use `inundationService()` from ./index.

import { InundationError } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
import type { Call, ConnectReply, ConnectRequest, FloodReply, FromWorker, Ops, ToWorker } from './protocol';

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface Waiting extends Pending {
	args: Ops['flood']['args'];
}

const superseded = () => new DOMException('superseded by a newer sea level', 'AbortError');

/** An array to hand over: itself if it owns its buffer, else a copy of its part. */
function own<T extends Float32Array | Uint8Array>(array: T): T {
	const { buffer } = array;
	if (buffer.byteLength === 0) {
		// A valid empty buffer accepts a view. A transferred buffer never does,
		// even in engines without ArrayBuffer.prototype.detached.
		try {
			new Uint8Array(buffer, 0, 0);
		} catch {
			throw new InundationError('wrong-length', 'connect empties its arrays. Pass fresh arrays for each grid.');
		}
	}
	return array.byteLength === buffer.byteLength && buffer instanceof ArrayBuffer ? array : (array.slice() as T);
}

/** A grid the worker has connected to the sea. */
export class ConnectedWindow implements ConnectReply {
	/**
	 * The lowest sea level at which the sea reaches each cell. What is under
	 * water at any level is one comparison per cell, `levels[i] <= seaLevel`,
	 * which needs no call to the worker. NaN: land without data. Infinity: land
	 * the sea never reaches. -Infinity: sea without elevation.
	 */
	readonly levels: Float32Array<ArrayBuffer>;
	/** Land cells without data: whether they flood is not known. Say so beside an area. */
	readonly missingLandCells: number;
	readonly milliseconds: number;
	private busy = false;
	private next: Waiting | null = null;

	constructor(
		reply: ConnectReply,
		private readonly live: () => boolean,
		private readonly call: <K extends 'flood' | 'release'>(op: K, args: Ops[K]['args']) => Promise<Ops[K]['result']>
	) {
		({ levels: this.levels, missingLandCells: this.missingLandCells, milliseconds: this.milliseconds } = reply);
	}

	/**
	 * Flooded land and its area at a sea level, with the depth of every cell if
	 * asked for. For a slider: one call at a time is in the worker, and of those
	 * that wait for it only the latest is made. The others reject with an
	 * `AbortError` (see `isAbort` in models/fair).
	 */
	flood(seaLevel: number, { depth = false } = {}): Promise<FloodReply> {
		return new Promise<FloodReply>((resolve, reject) => {
			this.next?.reject(superseded());
			this.next = { args: { seaLevel, depth }, resolve: resolve as Pending['resolve'], reject };
			this.advance();
		});
	}

	/** Abort the waiting call and free the grid after the current call. `levels` stays. */
	async release(): Promise<void> {
		this.next?.reject(new DOMException('this grid was released', 'AbortError'));
		this.next = null;
		if (!this.live()) return;
		try {
			await this.call('release', null);
		} catch (error) {
			// Stopping the worker also frees this grid, even during a release.
			if (this.live()) throw error;
		}
	}

	private advance(): void {
		const call = this.next;
		if (this.busy || !call) return;
		this.next = null;
		if (!this.live()) return call.reject(new Error('the inundation worker was stopped; connect the grid again'));
		this.busy = true;
		this.call('flood', call.args)
			.then(call.resolve, call.reject)
			.finally(() => {
				this.busy = false;
				this.advance();
			});
	}
}

export class InundationService {
	private worker: Worker | null = null;
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();

	constructor(
		private readonly spawn: () => Worker,
		private readonly module: () => { url: string; sha256: string }
	) {}

	/**
	 * Find the connection level of every cell of a grid. The arrays are
	 * **transferred** to the worker and empty afterwards; pass copies of what
	 * is still needed. Rejects with an `InundationError`, whose `code` is, for
	 * example, `no-sea` for a grid without a sea cell.
	 */
	async connect(request: ConnectRequest): Promise<ConnectedWindow> {
		const { rows, cols, neighbours, bounds } = request;
		const args: ConnectRequest = { rows, cols, neighbours, bounds: { ...bounds }, elevation: own(request.elevation), sea: own(request.sea) };
		if (request.noData) args.noData = own(request.noData);
		const buffers = [args.elevation, args.sea, args.noData].flatMap((array) => (array ? [array.buffer as ArrayBuffer] : []));
		const window = this.nextId;
		const reply = this.call('connect', window, args, [...new Set(buffers)]);
		// Another worker does not have this grid.
		const worker = this.worker;
		return new ConnectedWindow(await reply, () => worker !== null && this.worker === worker, (op, args) => this.call(op, window, args));
	}

	/** Stop the worker and reject what is waiting. Its memory and its grids are gone; the next `connect` starts a new one. */
	dispose(reason = 'the inundation worker was stopped'): void {
		this.worker?.terminate();
		this.worker = null;
		const waiting = [...this.pending.values()];
		this.pending.clear();
		for (const call of waiting) call.reject(new Error(reason));
	}

	private call<K extends keyof Ops>(op: K, window: number, args: Ops[K]['args'], transfer: Transferable[] = []): Promise<Ops[K]['result']> {
		return new Promise<Ops[K]['result']>((resolve, reject) => {
			const worker = this.start();
			const id = this.nextId++;
			worker.postMessage({ type: 'call', id, window, op, args } as Call, transfer);
			this.pending.set(id, { resolve: resolve as Pending['resolve'], reject });
		});
	}

	private receive(data: FromWorker): void {
		const call = this.pending.get(data.id);
		if (!call) return;
		this.pending.delete(data.id);
		if (data.ok) return call.resolve(data.result);
		call.reject(data.code ? new InundationError(data.code, data.message.replace(/^wdm-inundation: /, '')) : new Error(data.message));
		if (data.fatal) this.dispose(data.message);
	}

	private start(): Worker {
		if (this.worker) return this.worker;
		const { url, sha256 } = this.module();
		const worker = this.spawn();
		worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
		worker.onerror = (event) => {
			event.preventDefault();
			this.dispose(`the inundation worker failed: ${event.message || 'unknown error'}`);
		};
		this.worker = worker;
		worker.postMessage({ type: 'init', url, sha256 } satisfies ToWorker);
		return worker;
	}
}
