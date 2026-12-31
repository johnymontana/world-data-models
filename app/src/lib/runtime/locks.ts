// Cross-tab ownership of a durable store.
//
// An OPFS store has exactly one opener: its sync access handles are exclusive,
// and a second open fails with `storage locked`. One tab therefore owns each
// store name, and says so with a Web Lock held on the page thread, so that
// ownership outlives a worker being replaced. A tab that finds the lock held
// reports "owned by another tab" and queues: it is granted the store when the
// owner closes, crashes or hands the store over on request.

export interface ClaimEvents {
	/** This tab now owns the store: open it. */
	onGranted: () => void;
	/** Another tab owns the store; this tab is queued behind it. */
	onHeld: () => void;
	/** Another tab asked for the store: close it, then the claim is released. */
	onHandover: () => Promise<void>;
}

export interface Claim {
	readonly owned: boolean;
	/** Ask the owning tab to hand the store over to this one. */
	requestHandover(): void;
	/** Give the store up (or stop waiting for it) for good. */
	release(): void;
}

const lockName = (store: string) => `wdm:store:${store}`;

export function claimStore(store: string, events: ClaimEvents): Claim {
	const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
	if (!locks) {
		// No Web Locks: open anyway and let the engine's own lock arbitrate.
		queueMicrotask(events.onGranted);
		return { owned: true, requestHandover() {}, release() {} };
	}

	const channel = new BroadcastChannel(lockName(store));
	const waiting = new AbortController();
	let owned = false;
	let released = false;
	let letGo: (() => void) | undefined;

	const hold = async (): Promise<void> => {
		if (released) return;
		owned = true;
		events.onGranted();
		// The lock is held for as long as this promise is pending.
		await new Promise<void>((resolve) => (letGo = resolve));
		owned = false;
	};

	const queue = (): void => {
		events.onHeld();
		// Not an error: aborting the wait is how `release()` leaves the queue.
		locks.request(lockName(store), { signal: waiting.signal }, hold).catch(() => {});
	};

	channel.onmessage = (event: MessageEvent<string>) => {
		if (event.data !== 'handover' || !owned) return;
		void events.onHandover().then(() => {
			letGo?.();
			// Rejoin the queue behind the tab that asked.
			if (!released) queueMicrotask(queue);
		});
	};

	void locks.request(lockName(store), { ifAvailable: true }, (lock) => (lock ? hold() : queue()));

	return {
		get owned() {
			return owned;
		},
		requestHandover: () => channel.postMessage('handover'),
		release() {
			released = true;
			waiting.abort();
			letGo?.();
			channel.close();
		}
	};
}
