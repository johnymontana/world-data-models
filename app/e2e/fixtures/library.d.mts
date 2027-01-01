import type { Entry, EntryType } from '../../../knowledge/core/index.mjs';

export const GONE: string;
export const SHARED_SOURCE: string;
export const LIBRARY_COUNTS: Partial<Record<EntryType, number>>;
export function sharedEntries(): Entry[];
export function libraryStatements(): { cypher: string; params: { rows: Record<string, unknown>[] } }[];
