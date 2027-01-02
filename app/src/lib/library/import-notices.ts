// A tab that found no library has no Web Lock to tell it when one appears.
// Send no entry or identifier. Each reader checks its own storage as usual.
const channel = 'wdm:library:import';

export function announceImport(): void {
	try {
		const notices = new BroadcastChannel(channel);
		notices.postMessage(null);
		notices.close();
	} catch {
		// A missing channel must not turn a committed import into a reported failure.
	}
}

export function onImport(look: () => void): () => void {
	if (typeof BroadcastChannel === 'undefined') return () => {};
	const notices = new BroadcastChannel(channel);
	notices.onmessage = look;
	return () => notices.close();
}
