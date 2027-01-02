// The page side of the FaIR worker. Pages use `fairService()` from ./index.

import { pageReader, rememberScenarios, scenarioFiles } from '../../packs/usage';
import type { FromWorker, Ops, ToWorker, WorkerConfig } from './protocol';
import type { EmissionsPath, EmissionsTable, FairInfo, FairRequest, FairRun, ScenarioInfo } from './types';

export interface RunControl {
	/** Abort to give the run up; the promise rejects with an `AbortError`. */
	signal?: AbortSignal;
	/**
	 * Latest wins: a run with the same key that has not finished is aborted when
	 * this one starts. Give each independent view its own key; runs without a
	 * key, or with different keys, share the worker.
	 */
	supersede?: string;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

/** True for a run that was aborted or superseded: not a failure, so show nothing. */
export const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError';

export class FairService {
	private manifestHash?: string | undefined;
	private worker: Worker | null = null;
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private readonly latest = new Map<string, AbortController>();
	private infoOnce: Promise<FairInfo> | undefined;

	constructor(
		private readonly spawn: () => Worker,
		private readonly config: () => WorkerConfig
	) {}

	/** Model, pack, species and scenario metadata. Asked of the worker once. */
	info(): Promise<FairInfo> {
		if (!this.infoOnce) {
			this.infoOnce = this.call('info', null);
			this.infoOnce.catch(() => (this.infoOnce = undefined));
		}
		const add = pageReader();
		return this.infoOnce.then((info) => {
			this.credit(add);
			return info;
		});
	}

	async listScenarios(): Promise<ScenarioInfo[]> {
		return (await this.info()).scenarios;
	}

	/** The emissions of some species along a path, edits applied, for charts and editors. */
	emissions(request: EmissionsPath & { species: string[] }): Promise<EmissionsTable> {
		return this.call('emissions', request);
	}

	/** Run the ensemble. Rejects with an `AbortError` (see `isAbort`) if given up or superseded. */
	async run(request: FairRequest, control: RunControl = {}): Promise<FairRun> {
		const { supersede, signal } = control;
		if (supersede === undefined) return this.call('run', request, signal);
		this.latest.get(supersede)?.abort(new DOMException('superseded by a newer run', 'AbortError'));
		const mine = new AbortController();
		this.latest.set(supersede, mine);
		try {
			return await this.call('run', request, signal ? AbortSignal.any([signal, mine.signal]) : mine.signal);
		} finally {
			if (this.latest.get(supersede) === mine) this.latest.delete(supersede);
		}
	}

	/** Stop the worker and reject what is waiting. The next call starts a new one. */
	dispose(reason = 'the FaIR worker was stopped'): void {
		this.worker?.terminate();
		this.worker = null;
		this.manifestHash = undefined;
		this.infoOnce = undefined;
		const waiting = [...this.pending.values()];
		this.pending.clear();
		for (const call of waiting) call.reject(new Error(reason));
	}

	private credit(add: ReturnType<typeof pageReader>, scenario?: string) {
		const facts = this.manifestHash && scenarioFiles(this.manifestHash, scenario);
		if (facts) add(facts);
	}

	private call<K extends keyof Ops>(op: K, args: Ops[K]['args'], signal?: AbortSignal): Promise<Ops[K]['result']> {
		return new Promise<Ops[K]['result']>((resolve, reject) => {
			if (signal?.aborted) return reject(abortError(signal));
			const add = pageReader();
			const worker = this.start();
			const id = this.nextId++;
			const onAbort = () => {
				this.pending.delete(id);
				this.send(worker, { type: 'cancel', id });
				reject(abortError(signal!));
			};
			signal?.addEventListener('abort', onAbort, { once: true });
			const settled = () => signal?.removeEventListener('abort', onAbort);
			this.pending.set(id, {
				resolve: (value) => {
					settled();
					if (args) this.credit(add, args.scenario);
					resolve(value as Ops[K]['result']);
				},
				reject: (error) => (settled(), reject(error))
			});
			try {
				this.send(worker, { type: 'call', id, op, args } as ToWorker);
			} catch (err) {
				// An argument that cannot be cloned, such as a Svelte `$state` proxy.
				this.pending.delete(id);
				settled();
				reject(err);
			}
		});
	}

	private send(worker: Worker, message: ToWorker): void {
		worker.postMessage(message);
	}

	private start(): Worker {
		if (this.worker) return this.worker;
		const config = this.config();
		const worker = this.spawn();
		worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
			if ('opened' in data) {
				rememberScenarios(data.opened);
				this.manifestHash = data.opened.sha256;
				return;
			}
			const call = this.pending.get(data.id);
			this.pending.delete(data.id);
			if (data.ok) return call?.resolve(data.result);
			call?.reject(new Error(data.message));
			if (data.fatal) this.dispose(data.message);
		};
		worker.onerror = (event) => {
			event.preventDefault();
			this.dispose(`the FaIR worker failed: ${event.message || 'unknown error'}`);
		};
		this.worker = worker;
		this.send(worker, { type: 'init', config });
		return worker;
	}
}

// A caller's own abort reason can be anything; `isAbort` must still recognise it.
const abortError = (signal: AbortSignal): DOMException =>
	signal.reason instanceof DOMException && signal.reason.name === 'AbortError' ? signal.reason : new DOMException('the run was aborted', 'AbortError');
