// FaIR for pages. One worker serves the whole app, whichever page is open.

import { asset } from '$app/paths';
import { modelModule } from '../wasm';
import { FairService } from './service';

let shared: FairService | undefined;

/** The app's FaIR service. The worker starts on the first call, not here. */
export function fairService(): FairService {
	return (shared ??= new FairService(
		() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'model:fair' }),
		() => {
			const { crate, version, sha256, url } = modelModule('wdm-fair');
			return { crate, version, sha256, wasmUrl: url, manifestUrl: new URL(asset('model-packs/scenarios/manifest.json'), location.href).href };
		}
	));
}

export { affectedBy, bandAt, periodSummary, valueAt } from './read';
export { isAbort, type FairService, type RunControl } from './service';
export type * from './types';
