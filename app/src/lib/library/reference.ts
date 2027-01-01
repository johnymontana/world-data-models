// The shared knowledge graph as entries, which an import is checked against.
// The `knowledge` store holds flattened rows; an entry cannot be rebuilt from
// them. scripts/sync-knowledge.mjs writes the file.

import type { Entry, Item } from '../../../../knowledge/core/index.mjs';
import { VerifiedPack } from '../packs/verified';

export interface Reference {
	/** Every entry of the shared graph, without the quotations. */
	entries: Entry[];
	/** Ids that were used once and may not be used again, as `validateEntries` takes them. */
	retired: Item[];
}

/** Download the reference entries, or reject if a byte differs from the manifest. */
export async function loadReference(manifestUrl: string): Promise<Reference> {
	const pack = await VerifiedPack.open<{ format?: unknown }>(manifestUrl);
	if (pack.manifest.format !== 1) throw new Error(`${pack.url}: format ${String(pack.manifest.format)} is not known`);
	const { entries, retired } = JSON.parse(await pack.text('entries.json')) as { entries: Entry[]; retired: unknown[] };
	return { entries, retired: retired.map((entry) => ({ entry })) };
}
