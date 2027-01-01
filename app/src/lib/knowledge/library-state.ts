// What the knowledge page knows of the visitor's `library`: there, not there, or
// out of reach. The store is defined in runtime/shared.ts and opened through
// `openStore('library')`, which never creates it. This only follows its status.

import { LIBRARY_STORE } from '../../../../knowledge/core/index.mjs';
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
	let stopped = false;
	const registered = () => runtime.snapshot().stores.find((store) => store.name === LIBRARY_STORE);
	const workerFailed = (id: string) => runtime.snapshot().workers.find((worker) => worker.id === id)?.status === 'failed';

	function set(next: LibraryState | null) {
		if (!next || JSON.stringify(next) === JSON.stringify(current)) return;
		current = next;
		show(next);
	}

	async function find(): Promise<LibraryState | null> {
		try {
			// `openStore` answers with what it has. One that failed, or waits for another tab, is asked for anew.
			if (['failed', 'owned-elsewhere'].includes(registered()?.status ?? '')) await runtime.removeStore(LIBRARY_STORE);
			const info = await open();
			// A worker that was given up on stays so until it is restarted, and that opens its stores again.
			if (info.status === 'failed' && workerFailed(info.worker)) await runtime.restartWorker(info.worker).catch(() => {});
			const state = stateOf(info);
			// Give its name back: this tab cannot use the library, and another might.
			if (state?.status === 'failed' && registered()) await runtime.removeStore(LIBRARY_STORE);
			return state;
		} catch (err) {
			return failed(err instanceof Error ? err.message : String(err));
		}
	}

	const unsubscribe = runtime.subscribe(() => {
		const info = registered();
		// A look takes the store out and puts it back, and leaves one that failed out.
		if (looking || !looked || (!info && current?.status === 'failed')) return;
		set(stateOf(info));
	});

	return {
		look() {
			looking ??= find().then((found) => {
				looking = undefined;
				looked = true;
				const info = registered();
				// If it is being opened after all, the next change says how that ended.
				if (!stopped) set(info ? stateOf(info) : found);
			});
			return looking;
		},
		stop() {
			stopped = true;
			unsubscribe();
		}
	};
}
