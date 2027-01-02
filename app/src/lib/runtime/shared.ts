// The app's one coordinator. Stores stay open while the visitor moves between
// pages, and a durable store has one owner per browser, so a page must never
// build a `Constellation` of its own: a second one in the same tab would find
// `workspace` locked by the first.

import { pageReader } from '../packs/usage';
import { packFacts } from '../lineage/pack-facts';
import { asset } from '$app/paths';
import { Constellation, defaultStores, INTERACTIVE_EXPRESSION_BYTES } from './constellation';
import { storeOpener } from './opener';
import { STANDING_WORKER_BYTES } from './memory';
import { engineWasmUrl, spawnStoreHost } from './spawn';
import type { StoreInfo, StoreSpec } from './types';

/** Default for workers without a more specific budget. */
export const MEMORY_BUDGET = 1024 * 1024 * 1024;

export type StandingStore = 'knowledge' | 'atlas' | 'workspace' | 'library';

/**
 * What the user imported (src/lib/library). Not one of `defaultStores`: the
 * Stores page opens all of those, and this store exists only once something was
 * imported. It shares the workspace's worker.
 */
export const LIBRARY: StoreSpec = { name: 'library', kind: 'opfs', worker: 'workspace', memoryBudgetBytes: STANDING_WORKER_BYTES, create: 'never' };

let constellation: Constellation | undefined;
let open: ReturnType<typeof storeOpener> | undefined;

/** The coordinator, with no stores open until `openStore` is called. */
export function sharedConstellation(): Constellation {
	constellation ??= new Constellation({
		spawn: spawnStoreHost, wasmUrl: engineWasmUrl, stores: [], memoryBudgetBytes: MEMORY_BUDGET,
		engineOptions: { expressionMemoryLimit: INTERACTIVE_EXPRESSION_BYTES }
	});
	return constellation;
}

/**
 * Open a standing store, once per tab: later calls wait for the same opening.
 * Resolves when the store is ready, failed or owned by another tab; look at
 * `status`. The first call for any store loads the 17 MB engine, so open only
 * what the page uses. `spec` replaces the standard definition (used by the
 * Stores page to open `knowledge` from a bundle).
 *
 * `library` is opened only if it exists: otherwise its status is `absent` and
 * nothing is created. Only an import creates it, through src/lib/library, also
 * while such a look is under way.
 */
export function openStore(name: StandingStore, spec?: StoreSpec): Promise<StoreInfo> {
	open ??= storeOpener(sharedConstellation());
	const standard = [...defaultStores((pack) => asset(`packs/${pack}/manifest.json`)), LIBRARY].find((s) => s.name === name)!;
	const add = pageReader();
	return open(spec ? { memoryBudgetBytes: standard.memoryBudgetBytes, ...spec } : standard).then((store) => {
		// The first caller may have opened a different source in this tab.
		const opened = store.source?.type === 'bundle' ? store.source.report : store.seed?.opened;
		if (opened) add(packFacts(opened.manifest, opened));
		return store;
	});
}
