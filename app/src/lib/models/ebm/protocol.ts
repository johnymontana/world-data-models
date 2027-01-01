// Messages between the page and the energy balance worker.

import type { LatitudeParams, LatitudeRequest, LatitudeState, SweepRequest, SweepRun, TransientRequest, TransientRun, TwoLayerRequest, TwoLayerRun } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';

export interface Ops {
	defaults: { args: null; result: LatitudeParams };
	equilibrium: { args: LatitudeRequest; result: LatitudeState };
	transient: { args: TransientRequest; result: TransientRun };
	sweep: { args: SweepRequest; result: SweepRun };
	twoLayer: { args: TwoLayerRequest; result: TwoLayerRun };
}

export type ToWorker = { type: 'init'; url: string; sha256: string } | { type: 'call'; id: number; op: keyof Ops; args: unknown };

export type FromWorker =
	| { id: number; ok: true; result: unknown }
	/** `fatal`: the module did not load or has trapped; the worker is of no more use. */
	| { id: number; ok: false; message: string; fatal: boolean };
