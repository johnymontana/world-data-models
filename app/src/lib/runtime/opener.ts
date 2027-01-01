import type { Constellation } from './constellation';
import type { StoreInfo, StoreSpec } from './types';

// A second caller can obtain its own opener for the same coordinator.
// Both must await the same opening and see a replacement after deletion.
const openings = new WeakMap<Constellation, Map<string, Promise<StoreInfo>>>();

/**
 * Open stores of one coordinator, each once: later calls wait for the same
 * opening, and their `spec` is not used. One that was absent, removed or deleted
 * is no longer there, and is opened anew.
 *
 * The exception is a `create: 'now'` that meets an opening which only looks for
 * the store: it waits for the look, and creates the store if there is none.
 */
export function storeOpener(constellation: Constellation): (spec: StoreSpec) => Promise<StoreInfo> {
	const opened = openings.get(constellation) ?? new Map<string, Promise<StoreInfo>>();
	openings.set(constellation, opened);
	const open = async (spec: StoreSpec): Promise<StoreInfo> => {
		const { name } = spec;
		const earlier = opened.get(name);
		if (earlier && constellation.has(name)) {
			const info = await earlier;
			if (spec.create !== 'now' || info.status !== 'absent') return info;
			// The earlier opening may have settled as owned-elsewhere, then found
			// no files on its turn. Let its lock go before asking for the name anew.
			const current = await constellation.waitForRelease(info);
			// addStore can also be called directly on the coordinator.
			if (current && opened.get(name) === earlier) {
				opened.set(name, Promise.resolve(current));
				return current;
			}
			return open(spec);
		}
		const opening = constellation.addStore(spec);
		opened.set(name, opening);
		return opening;
	};
	return open;
}
