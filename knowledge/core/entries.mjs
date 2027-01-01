// One entry, one file: where it lives, how it is written and how it is read.

import { ID_PATTERN, TYPES, fieldsOf } from './schema.mjs';
import { compareText } from './text.mjs';

/** Where the entries live, from the root of the repository. */
export const ENTRIES_DIR = 'knowledge/entries';
/** One file per id that was once used and must never be used again. */
export const RETIRED_DIR = 'knowledge/retired';
/** Larger than any real entry; a file above it is refused unread. */
export const MAX_ENTRY_BYTES = 256 * 1024;

/** The path of an entry's file: `knowledge/entries/<type directory>/<id>.json`. */
export function entryPath(entry) {
	if (!Object.hasOwn(TYPES, entry.type) || !ID_PATTERN.test(entry.id)) throw new Error('an entry needs a known type and a valid id to have a path');
	return `${ENTRIES_DIR}/${TYPES[entry.type].dir}/${entry.id}.json`;
}

// Fields in schema order; anything unknown after them, so that a mistake stays
// visible and validation reports it. Id lists are sorted: their order has no meaning.
function ordered(fields, value) {
	const out = {};
	const put = (name, item) => Object.defineProperty(out, name, { value: item, enumerable: true, configurable: true, writable: true });
	for (const [name, spec] of Object.entries(fields)) {
		if (!Object.hasOwn(value, name) || value[name] === undefined) continue;
		const item = value[name];
		if (spec.kind === 'object' && item && typeof item === 'object') put(name, ordered(spec.fields, item));
		else if (spec.kind === 'objects' && Array.isArray(item)) put(name, item.map((part) => (part && typeof part === 'object' ? ordered(spec.fields, part) : part)));
		else if ((spec.kind === 'links' || spec.sorted) && Array.isArray(item)) put(name, [...item].sort(compareText));
		else put(name, item);
	}
	for (const name of Object.keys(value)) if (!Object.hasOwn(fields, name)) put(name, value[name]);
	return out;
}

/** An entry with its fields and id lists in canonical order. */
export function canonicalEntry(entry) {
	if (!Object.hasOwn(TYPES, entry?.type ?? '')) return entry;
	return ordered(fieldsOf(entry.type), entry);
}

/** The text of an entry's file. The same entry always gives the same bytes. */
export function formatEntry(entry) {
	return JSON.stringify(canonicalEntry(entry), null, 2) + '\n';
}

/** Read the text of an entry's file. Throws with a plain message if it is not JSON. */
export function parseEntry(text) {
	if (text.length > MAX_ENTRY_BYTES) throw new Error(`is larger than ${MAX_ENTRY_BYTES} bytes`);
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`is not valid JSON: ${error.message}`);
	}
}
