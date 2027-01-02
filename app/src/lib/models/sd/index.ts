// The graph and the numerical worker are both opened on demand.
import { asset } from '$app/paths';
import { sharedConstellation } from '../../runtime/shared';
import { modelModule } from '../wasm';
import { SdService } from './service';
import { WORLD3_STORE, world3Reader } from './store';
import type { SystemGraph } from './types';

let read: ReturnType<typeof world3Reader> | undefined;
let service: SdService | undefined;

export function world3Graph(): Promise<SystemGraph> {
	read ??= world3Reader(sharedConstellation(), asset(`packs/${WORLD3_STORE}/manifest.json`));
	return read();
}

export function sdService(): SdService {
	return (service ??= new SdService(
		() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'model:sd' }),
		() => modelModule('wdm-sd')
	));
}

export { isAbort } from '../fair/service';
export { compile } from './compiler';
export { WORLD3_STORE } from './store';
export type { SdRun, SdService } from './service';
export type { SystemGraph, SystemModel, SystemVariable, SystemEdge } from './types';
export { describeWorld3Run } from './describe';
