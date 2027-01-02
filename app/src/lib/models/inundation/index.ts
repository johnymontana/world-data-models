// Connected inundation for pages. One worker serves the whole app.
//
//   const window = await inundationService().connect({ rows, cols, elevation, noData, sea, neighbours: 8, bounds });
//   window.levels[i] <= seaLevel              // under water: what a map colours
//   (await window.flood(seaLevel)).area       // m² of land
//   await window.release();
//
// Definition, rules and what is left out: crates/wdm-inundation/README.md,
// which also gives the largest window to accept.

import { modelModule } from '../wasm';
import { InundationService } from './service';

let shared: InundationService | undefined;

/** The app's inundation service. The worker starts on the first call, not here. */
export function inundationService(): InundationService {
	return (shared ??= new InundationService(
		() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'model:inundation' }),
		() => {
			const { url, sha256 } = modelModule('wdm-inundation');
			return { url, sha256 };
		}
	));
}

/** The module the service gave to the worker, for the run registry. */
export const inundationModule = () => modelModule('wdm-inundation');

export { describeInundationRun } from './describe';
export { InundationError } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
export type { GridBounds, InundationErrorCode } from '../../../../../crates/wdm-inundation/js/wdm-inundation.mjs';
export type { ConnectRequest, FloodReply } from './protocol';
export type { ConnectedWindow, InundationService } from './service';
