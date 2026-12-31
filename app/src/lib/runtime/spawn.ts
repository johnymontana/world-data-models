// The two bundler-specific lines of the runtime, kept apart from the rest: how
// to start a store-host worker and where the engine's .wasm is served from.
// Vite rewrites both to hashed assets on the app's own origin.

import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';

export const engineWasmUrl: string = wasmUrl;

export function spawnStoreHost(workerId: string): Worker {
	return new Worker(new URL('./host.worker.ts', import.meta.url), { type: 'module', name: `store-host:${workerId}` });
}
