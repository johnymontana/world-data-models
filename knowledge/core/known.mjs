// What the graph already knows, for tools that look for something new.

import { byId, entryTitle } from './labels.mjs';
import { compareText } from './text.mjs';

/**
 * @returns {ids, dois, sources, terms}
 *   ids      every id
 *   dois     {doi: id of its source}
 *   sources  [{id, kind, doi?, url?, version?, title, year}]
 *   terms    [{id, type, terms}] for concepts, variables and models: the name
 *            and its aliases, as search terms
 */
export function knownItems(entries) {
	const sorted = byId(entries);
	const sources = sorted.filter((entry) => entry.type === 'Source');
	return {
		ids: sorted.map((entry) => entry.id),
		dois: Object.fromEntries(sources.filter((source) => source.doi).map((source) => [source.doi, source.id]).sort(([a], [b]) => compareText(a, b))),
		sources: sources.map(({ id, kind, doi, url, version, title, year }) => ({ id, kind, doi, url, version, title, year })),
		terms: sorted.filter((entry) => ['Concept', 'Variable', 'Model'].includes(entry.type)).map((entry) => ({ id: entry.id, type: entry.type, terms: [entryTitle(entry), ...(entry.aliases ?? [])] }))
	};
}
