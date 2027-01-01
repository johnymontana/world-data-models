// Sees the visitor's `library` store if there is one, and never makes one.
//
// The library is created by the first import. Opening an OPFS store creates it,
// so its directory is looked for before the store is added.

import { LIBRARY_STORE } from '../../../../knowledge/core/index.mjs';
import type { Constellation } from '../runtime';

/** `elsewhere`: another tab has it open, and a durable store has one owner. */
export type LibraryState = { status: 'none' } | { status: 'ready' } | { status: 'elsewhere' } | { status: 'failed'; detail: string };

/** Where the engine keeps `opfs://wdm-library` (`prepareOpfs` in @relate/relate-wasm; the name is from `openSpec` in the coordinator). */
const DIRECTORY = ['relate', `wdm-${LIBRARY_STORE}`];

const WORKER = 'workspace';

export async function libraryExists(): Promise<boolean> {
	try {
		let directory = await navigator.storage.getDirectory();
		for (const name of DIRECTORY) directory = await directory.getDirectoryHandle(name);
		return true;
	} catch {
		// Not there, or this browser gives the page no private storage, and then there is no library either.
		return false;
	}
}

let looking: Promise<LibraryState> | undefined;

/** Open the library if it exists. Call it again to look again. */
export function openLibrary(runtime: Constellation): Promise<LibraryState> {
	// A visitor who leaves the page and comes back while it opens waits for the same opening.
	looking ??= look(runtime).finally(() => (looking = undefined));
	return looking;
}

async function look(runtime: Constellation): Promise<LibraryState> {
	const open = () => runtime.snapshot().stores.find((store) => store.name === LIBRARY_STORE);
	try {
		// A store that failed stays failed until it is made anew, and a worker that was given up on until it is restarted.
		if (open()?.status === 'failed') await runtime.removeStore(LIBRARY_STORE);
		if (runtime.snapshot().workers.find((worker) => worker.id === WORKER)?.status === 'failed') await runtime.restartWorker(WORKER);
	} catch (err) {
		return { status: 'failed', detail: err instanceof Error ? err.message : String(err) };
	}
	if (!open() && !(await libraryExists())) return { status: 'none' };
	// Nothing may be awaited between this look and `addStore`, which refuses a name it has.
	const info = open() ?? (await runtime.addStore({ name: LIBRARY_STORE, kind: 'opfs', worker: WORKER }));
	if (info.status === 'ready') return { status: 'ready' };
	if (info.status === 'owned-elsewhere') {
		// Leave the queue: granted later, this tab would take the store from an import, or make it again after it was deleted.
		await runtime.removeStore(LIBRARY_STORE);
		return { status: 'elsewhere' };
	}
	const detail = info.detail || `it is ${info.status}`;
	// Give its name back: this tab cannot use the library, and another might.
	if (info.status === 'failed') await runtime.removeStore(LIBRARY_STORE);
	return { status: 'failed', detail };
}
