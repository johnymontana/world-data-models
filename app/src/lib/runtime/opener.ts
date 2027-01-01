import type { Constellation } from './constellation';
import type { StoreInfo, StoreSpec } from './types';

/**
 * Open stores of one coordinator, each once: later calls wait for the same
 * opening, and their `spec` is not used. One that was absent, removed or deleted
 * is no longer there, and is opened anew.
 *
 * The exception is a `create: 'now'` that meets an opening which only looks for
 * the store: it waits for the look, and creates the store if there is none.
 */
export function storeOpener(constellation: Constellation): (spec: StoreSpec) => Promise<StoreInfo> {
	const opened = new Map<string, Promise<StoreInfo>>();
	const open = async (spec: StoreSpec): Promise<StoreInfo> => {
		const { name } = spec;
		const earlier = opened.get(name);
		if (earlier && constellation.has(name)) {
			const info = await earlier;
			if (spec.create !== 'now' || info.status !== 'absent') return info;
			// Still there: its name is being freed. Trying again at once would never let that happen.
			if (constellation.has(name) && opened.get(name) === earlier) return info;
			return open(spec);
		}
		const opening = constellation.addStore(spec);
		opened.set(name, opening);
		return opening;
	};
	return open;
}
