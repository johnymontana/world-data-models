import type { Entry, EntryType, Provenance } from '../../../knowledge/core/index.mjs';

export const GONE: string;
export const SHARED_SOURCE: string;
export const LIBRARY_COUNTS: Partial<Record<EntryType, number>>;
export const IMPORTS: [entries: Entry[], provenance: Provenance][];
export function sharedEntries(): Entry[];
export function libraryStatements(): { cypher: string; params: { rows: Record<string, unknown>[] } }[];
export function earlierReference(manifestText: string, entriesText: string): { manifest: string; entries: string };
