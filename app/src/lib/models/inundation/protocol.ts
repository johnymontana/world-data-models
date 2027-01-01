// Messages between the page and the inundation worker.

import type { ElevationGrid, Flooded, GridBounds, InundationErrorCode } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';

export interface ConnectRequest extends ElevationGrid {
	bounds: GridBounds;
}

/** What the worker answers when a grid is connected. */
export interface ConnectReply {
	levels: Float32Array<ArrayBuffer>;
	missingLandCells: number;
	/** Milliseconds in the module, its copies included. */
	milliseconds: number;
}

export interface FloodReply extends Flooded {
	depth: Float32Array<ArrayBuffer> | null;
	/** How often the priority queue has run in this worker: a new sea level leaves it as it was. */
	queueRuns: number;
	/** Memory of the module, which never shrinks. */
	memoryBytes: number;
}

export interface Ops {
	connect: { args: ConnectRequest; result: ConnectReply };
	flood: { args: { seaLevel: number; depth: boolean }; result: FloodReply };
	release: { args: null; result: null };
}

/** `window` is the number the page gave the connected grid. */
export type Call = { [K in keyof Ops]: { type: 'call'; id: number; window: number; op: K; args: Ops[K]['args'] } }[keyof Ops];

export type ToWorker = { type: 'init'; url: string; sha256: string } | Call;

export type FromWorker =
	| { id: number; ok: true; result: unknown }
	/**
	 * `code`: the model refused the input. `fatal`: the module did not load or
	 * has trapped; the worker is of no more use.
	 */
	| { id: number; ok: false; message: string; code?: InundationErrorCode; fatal: boolean };
