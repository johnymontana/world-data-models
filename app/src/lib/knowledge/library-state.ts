// What the knowledge page knows of the visitor's `library`: there, not there, or
// out of reach. The store is defined in runtime/shared.ts and opened through
// `openStore('library')`, which never creates it. This only follows its status.

import { LIBRARY_STORE } from '../../../../knowledge/core/index.mjs';
import { onImport } from '../library/import-notices';
import type { Constellation, StoreInfo } from '../runtime';

/** `elsewhere`: another tab has it open, and a durable store has one owner. */
export type LibraryState = { status: 'none' } | { status: 'ready' } | { status: 'elsewhere' } | { status: 'failed'; detail: string };

export interface LibraryWatch {
	/** Look for the library, anew if it was out of reach. Never rejects. */
	look(): Promise<void>;
	stop(): void;
}

const failed = (detail: string): LibraryState => ({ status: 'failed', detail });

/** Null while it is being opened: what was known before stands until there is an answer. */
function stateOf(info: StoreInfo | undefined): LibraryState | null {
	switch (info?.status) {
		case undefined:
		case 'absent':
		case 'closed':
			return { status: 'none' };
		case 'ready':
			return { status: 'ready' };
		case 'owned-elsewhere':
			return { status: 'elsewhere' };
		case 'failed':
			return failed(info.detail || 'it did not open');
		default:
			return null;
	}
}

/**
 * Call `show` with the state of the library once it was looked for, and again
 * whenever that changes: a tab that waits gets the store when its owner closes,
 * and can be asked to hand it over. `open` is `openStore('library')`.
 */
export function watchLibrary(runtime: Constellation, open: () => Promise<StoreInfo>, show: (state: LibraryState) => void): LibraryWatch {
	let current: LibraryState | null = null;
	let looking: Promise<void> | undefined;
	let looked = false;
	let awaitingGrant = false;
	let stopped = false;
	const registered = () => runtime.snapshot().stores.find((store) => store.name === LIBRARY_STORE);
	const workerStatus = (id: string) => runtime.snapshot().workers.find((worker) => worker.id === id)?.status;

	function set(next: LibraryState | null) {
		if (!next) return;
		awaitingGrant = next.status === 'elsewhere';
		if (JSON.stringify(next) === JSON.stringify(current)) return;
		current = next;
		show(next);
	}

	async function find(): Promise<StoreInfo> {
		// `openStore` answers with what it has. Leave a worker replacement to the coordinator.
		const previous = registered();
		if (previous?.status === 'owned-elsewhere' || (previous?.status === 'failed' && workerStatus(previous.worker) !== 'restarting')) {
			await runtime.removeStore(LIBRARY_STORE);
		}
		const info = await open();
		// A worker that was given up on stays so until it is restarted, and that opens its stores again.
		if (info.status === 'failed' && workerStatus(info.worker) === 'failed') await runtime.restartWorker(info.worker).catch(() => {});
		return info;
	}

	/** Finish either a look or a failed opening when our turn in the queue came. */
	async function read(failedGrant?: StoreInfo) {
		let found: LibraryState | null;
		try {
			const result = failedGrant ?? (await find());
			// The grant can finish while the earlier look is returning.
			// Save the current reason before closing the store clears it.
			const info = registered();
			found = stateOf(info ?? result);
			if (info?.status === 'failed' && workerStatus(info.worker) !== 'restarting') {
				await runtime.removeStore(LIBRARY_STORE);
			}
		} catch (err) {
			found = failed(err instanceof Error ? err.message : String(err));
		}
		looking = undefined;
		looked = true;
		const info = registered();
		// If it is being opened after all, the next change says how that ended.
		if (stopped) return;
		// Our turn can start before the first look has even reported
		// 'elsewhere'. Keep watching the grant until opening finishes.
		if (info?.status === 'opening' || (info?.status === 'failed' && workerStatus(info.worker) === 'restarting')) {
			awaitingGrant = true;
			return;
		}
		set(info ? stateOf(info) : found);
	}

	function look() {
		return (looking ??= read());
	}

	const unsubscribe = runtime.subscribe(() => {
		const info = registered();
		// A look takes the store out and puts it back, and leaves one that failed out.
		if (looking || !looked || (!info && current?.status === 'failed')) return;
		if (awaitingGrant && info?.status === 'failed') {
			// During replacement the failure is temporary. Wait for the outcome of reopening.
			if (workerStatus(info.worker) !== 'restarting') looking = read(info);
			return;
		}
		set(stateOf(info));
	});

	const stopListening = onImport(async () => {
		// The first look may already have checked for files before the import finished.
		await looking;
		if (!stopped && current?.status === 'none') await look();
	});

	return {
		look,
		stop() {
			stopped = true;
			stopListening();
			unsubscribe();
		}
	};
}
