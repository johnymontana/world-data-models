// The message contract between the FaIR service (page) and its worker.

import type { EmissionsPath, EmissionsTable, FairInfo, FairRequest, FairRun } from './types';

export interface WorkerConfig {
	wasmUrl: string;
	crate: string;
	version: string;
	sha256: string;
	manifestUrl: string;
}

export interface Ops {
	info: { args: null; result: FairInfo };
	emissions: { args: EmissionsPath & { species: string[] }; result: EmissionsTable };
	run: { args: FairRequest; result: FairRun };
}

export type ToWorker =
	| { type: 'init'; config: WorkerConfig }
	| { type: 'cancel'; id: number }
	| { [K in keyof Ops]: { type: 'call'; id: number; op: K; args: Ops[K]['args'] } }[keyof Ops];

export type FromWorker =
	| { opened: import('../../packs/usage').OpenedPack }
	| { id: number; ok: true; result: unknown }
	/** `fatal`: the module trapped or never loaded; the worker must be replaced. */
	| { id: number; ok: false; message: string; fatal: boolean };
