// What kind of change is this? Automation may only add; anything that alters
// existing entries, or an assessed value in any way, is for a person.

import { RETIRED_DIR } from './entries.mjs';
import { compareText } from './text.mjs';
import { isProtectedClaim } from './validate.mjs';

/** From harmless to guarded. */
export const CHANGE_CLASSES = ['none', 'additive', 'editing', 'protected'];

/**
 * Compare two sets of files (items as `readFiles` returns them: entries and
 * retired ids together).
 *
 * additive   only new entry files, and nothing below
 * editing    an existing file is changed or removed, or an id is retired
 * protected  an assessed claim (see `isProtectedClaim`), or a source of one, is changed, removed,
 *            updated or superseded. A new file can do that through a link, so
 *            this looks at links as well as at files. A new protected claim or
 *            a new assessment report counts too, whether or not it links to an
 *            older one: whether a report really says so, or is one at all, is
 *            for a person to judge.
 *
 * @returns {class, added, changed, removed, reasons} with sorted paths
 */
export function classifyChange(before, after) {
	const old = new Map(before.map((item) => [item.path, item]));
	const now = new Map(after.map((item) => [item.path, item]));
	const added = [...now.keys()].filter((path) => !old.has(path)).sort(compareText);
	const changed = [...now.keys()].filter((path) => old.has(path) && old.get(path).text !== now.get(path).text).sort(compareText);
	const removed = [...old.keys()].filter((path) => !now.has(path)).sort(compareText);

	const entries = before.filter((item) => item.entry?.type).map((item) => item.entry);
	const index = new Map(entries.map((entry) => [entry.id, entry]));
	const assessed = new Set();
	for (const entry of entries) {
		if (entry.type !== 'Claim' || !isProtectedClaim(entry, (id) => index.get(id))) continue;
		assessed.add(entry.id);
		for (const support of entry.supported_by ?? []) assessed.add(support.source);
	}
	for (const entry of entries) if (entry.type === 'Source' && entry.kind === 'assessment-report') assessed.add(entry.id);

	const current = new Map(after.filter((item) => item.entry?.type).map((item) => [item.entry.id, item.entry]));
	const guarded = [];
	for (const path of [...changed, ...removed]) {
		const id = old.get(path).entry?.id;
		if (assessed.has(id)) guarded.push(`${id} is assessed, or a source of an assessed claim, and its file is ${now.has(path) ? 'changed' : 'removed'}`);
	}
	for (const path of [...added, ...changed]) {
		const entry = now.get(path).entry;
		if (!entry) continue;
		const previous = old.get(path)?.entry;
		if (!old.has(path)) {
			if (entry.type === 'Claim' && isProtectedClaim(entry, (id) => current.get(id))) guarded.push(`${entry.id} is a new claim that is assessed or rests on assessment reports alone`);
			if (entry.type === 'Source' && entry.kind === 'assessment-report') guarded.push(`${entry.id} is a new source of kind assessment-report`);
		}
		if (assessed.has(entry.id) && !old.has(path)) guarded.push(`${path} uses the id of an assessed entry`);
		for (const field of ['updates', 'supersedes']) {
			for (const id of Array.isArray(entry[field]) ? entry[field] : []) {
				const isNew = !(Array.isArray(previous?.[field]) && previous[field].includes(id));
				if (isNew && assessed.has(id)) guarded.push(`${entry.id} ${field} ${id}, which is assessed`);
			}
		}
	}
	const reasons = [...new Set(guarded)].sort(compareText);
	const retiring = added.some((path) => path.startsWith(`${RETIRED_DIR}/`));
	let kind = 'none';
	if (reasons.length > 0) kind = 'protected';
	else if (changed.length + removed.length > 0 || retiring) kind = 'editing';
	else if (added.length > 0) kind = 'additive';
	return { class: kind, added, changed, removed, reasons };
}

/** Ids that disappeared without being retired: they could be reused by mistake. */
export function unretiredIds(before, after) {
	const present = new Set(after.map((item) => item.entry?.id));
	return [...new Set(before.map((item) => item.entry?.id).filter((id) => id && !present.has(id)))].sort(compareText);
}
