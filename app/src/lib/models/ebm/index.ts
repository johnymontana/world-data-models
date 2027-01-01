// The energy balance models for pages. One worker serves the whole app.

import { modelModule } from '../wasm';
import type { EbmModule } from './describe';
import { EbmService } from './service';

let shared: EbmService | undefined;

/** The app's energy balance service. The worker starts on the first call, not here. */
export function ebmService(): EbmService {
	return (shared ??= new EbmService(
		() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'model:ebm' }),
		() => {
			const { url, sha256 } = modelModule('wdm-ebm');
			return { url, sha256 };
		}
	));
}

/** What ran, for the run registry. */
export const ebmModule = (): EbmModule => modelModule('wdm-ebm');

export * from './describe';
export { SETTLED_WITHIN, type Passage } from './passage';
export type { EbmService } from './service';
export type {
	Climate,
	LatitudeParams,
	LatitudeState,
	StartName,
	SweepRun,
	SweepVariable,
	Tipping,
	TwoLayerParams,
	TwoLayerRun
} from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
