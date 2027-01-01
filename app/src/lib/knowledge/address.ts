// The address of each view of the knowledge page, so that every one of them
// can be linked to and opens again after a reload.

import type { EntryType } from '../../../../knowledge/core/index.mjs';
import { ENTRY_TYPES, type Origin } from './queries';

export interface Address {
	/** One entry. */
	id?: string;
	/** The store to look it up in. Without it: the shared graph first, then the library. */
	store?: Origin;
	/** A search. */
	q?: string;
	/** All entries of a type, or a search among them. */
	type?: EntryType;
	/** Leave the visitor's library out. */
	hideLibrary?: boolean;
}

export function readAddress(params: Pick<URLSearchParams, 'get'>): Address {
	const address: Address = {};
	const [id, store, q, type] = ['id', 'store', 'q', 'type'].map((name) => params.get(name)?.trim());
	if (id) address.id = id;
	if (store === 'knowledge' || store === 'library') address.store = store;
	if (q) address.q = q;
	const known = ENTRY_TYPES.find((t) => t === type);
	if (known) address.type = known;
	if (params.get('library') === 'hide') address.hideLibrary = true;
	return address;
}

/** The query string, with its question mark; empty for the start view. */
export function writeAddress({ id, store, q, type, hideLibrary }: Address): string {
	const params = new URLSearchParams();
	if (id) params.set('id', id);
	if (id && store) params.set('store', store);
	if (q) params.set('q', q);
	if (type) params.set('type', type);
	if (hideLibrary) params.set('library', 'hide');
	const text = params.toString();
	return text && `?${text}`;
}
