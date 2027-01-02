// The local library: what the user imported in this browser. One per tab.
// docs/architecture/app-foundation.md says how a page uses it.

import { asset } from '$app/paths';
import { durableStoreExists } from '../runtime';
import { LIBRARY, openStore, sharedConstellation } from '../runtime/shared';
import { Library } from './library';
import { loadReference, type Reference } from './reference';

let instance: Library | undefined;
let reference: Promise<Reference> | undefined;

/** The shared graph's entries, downloaded once and only when an import needs them. A failed download is tried again. */
export function referenceEntries(): Promise<Reference> {
	if (!reference) {
		const loading = loadReference(asset('knowledge-entries/manifest.json'));
		reference = loading;
		loading.catch(() => (reference = undefined));
	}
	return reference;
}

/** The library of this browser. Opens and creates nothing by itself. */
export function library(): Library {
	return (instance ??= new Library({
		runtime: sharedConstellation(),
		exists: () => durableStoreExists(LIBRARY.name),
		open: (create) => openStore('library', create ? { ...LIBRARY, create: 'now' } : undefined),
		openKnowledge: () => openStore('knowledge'),
		reference: referenceEntries
	}));
}

export { ImportRefused, type EachEntry, type ImportList, type ImportRecord, type ImportReport, type Library, type SharedLink, type Stored } from './library';
export type { Reference } from './reference';
