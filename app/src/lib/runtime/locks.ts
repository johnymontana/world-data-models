// Cross-tab ownership of a durable store.
//
// An OPFS store has exactly one opener: its sync access handles are exclusive,
// and a second open fails with `storage locked`. One tab therefore owns each
// store name, and says so with a Web Lock held on the page thread, so that
// ownership outlives a worker being replaced. A tab that finds the lock held
// reports "owned by another tab" and queues: it is granted the store when the
// owner closes, crashes or hands the store over on request.
//
// Lock requests are granted first come, first served, but a handover is for the
// tab that asked. So every other waiting tab that hears the request gives up
// its next turn once and queues again, behind the tab that asked. When several
// tabs ask, the owner says which one it heard first, and the others, whose
// request is thereby settled, give up their turn like everyone else.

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
	/** Give the store up (or stop waiting for it) for good. Settles once the lock is free of this claim. */
	release(): Promise<void>;
}

const lockName = (store: string) => `wdm:store:${store}`;

export function claimStore(store: string, events: ClaimEvents): Claim {
	const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
	if (!locks) {
		// No Web Locks: open anyway and let the engine's own lock arbitrate.
		queueMicrotask(events.onGranted);
		return { owned: true, requestHandover() {}, release: () => Promise.resolve() };
	}

	const id = crypto.randomUUID();
	const channel = new BroadcastChannel(lockName(store));
	const waiting = new AbortController();
	let owned = false;
	let released = false;
	let handingOver = false;
	/** This tab asked for the store, and no tab has been chosen since. */
	let asked = false;
	/** The store is meant for another tab: let the next grant pass. */
	let yielding = false;
	let letGo: (() => void) | undefined;

	/** Returns true if the turn was passed on. */
	const hold = async (): Promise<boolean> => {
		if (released) return false;
		if (yielding) {
			yielding = false;
			return true;
		}
		owned = true;
		asked = false;
		events.onGranted();
		// The lock is held for as long as this promise is pending.
		await new Promise<void>((resolve) => (letGo = resolve));
		owned = false;
		return false;
	};

	// The claim has one lock request at a time: the next is made when the last has ended.
	const run = async (): Promise<void> => {
		await locks.request(lockName(store), { ifAvailable: true }, (lock) => lock && hold());
		while (!released) {
			events.onHeld();
			while (!released && (await locks.request(lockName(store), { signal: waiting.signal }, hold)));
		}
	};
	// Not an error: aborting the wait is how `release()` leaves the queue.
	const ended = run().catch(() => {});

	channel.onmessage = ({ data }: MessageEvent<{ from: string } | { chosen: string }>) => {
		if ('chosen' in data) {
			if (owned) return;
			asked = data.chosen === id;
			yielding = !asked;
			return;
		}
		if (!owned) {
			if (!asked) yielding = true;
			return;
		}
		if (handingOver) return;
		handingOver = true;
		channel.postMessage({ chosen: data.from });
		void events
			.onHandover()
			.catch(() => {})
			.then(() => {
				handingOver = false;
				letGo?.();
			});
	};

	return {
		get owned() {
			return owned;
		},
		requestHandover() {
			if (owned) return;
			asked = true;
			yielding = false;
			channel.postMessage({ from: id });
		},
		release() {
			released = true;
			waiting.abort();
			letGo?.();
			channel.close();
			return ended;
		}
	};
}
