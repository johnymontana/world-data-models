// From checked claims to entries of the knowledge format. Ids, dates, links and
// labels are made here; a model supplies none of them.

import { ID_PATTERN, canonicalEntry, isProtectedClaim, rangeText, textProblem } from '../../knowledge/core/index.mjs';
import { locatorOf } from './ground.mjs';
import { mayStoreQuote } from './kinds.mjs';
import { canonical } from './numbers.mjs';
import { titleWords } from './plain.mjs';

const STOP = new Set('a an the of and or for from in on to with by at as its is are using via new annual update between under over into how what why towards toward'.split(' '));
const cut = (text, max) => text.slice(0, max).replace(/-+$/, '');
const slug = (words) => words.join('-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');

/** An id nobody has: the base, or the base with a number behind it. */
function freeId(base, taken) {
	const stem = cut(slug([base]), 74);
	for (let n = 1; n < 10000; n++) {
		const id = n === 1 ? stem : `${stem}-${n}`;
		if (ID_PATTERN.test(id) && !taken.has(id)) {
			taken.add(id);
			return id;
		}
	}
	throw new Error('no id is free');
}

/** Surname, year and the first words of the title: "forster-2026-indicators-global-climate". */
function sourceIdBase(record) {
	const name = cut(slug(titleWords(record.family)), 24) || 'source';
	const topic = titleWords(record.title).filter((word) => !STOP.has(word) && /^[a-z0-9]+$/.test(word)).slice(0, 3);
	const version = record.version && ['dataset', 'software'].includes(record.kind) ? titleWords(record.version) : [];
	return [name, record.year, cut(slug(topic), 40), cut(slug(version), 10)].filter(Boolean).join('-');
}

const FIELDS = ['kind', 'title', 'authors', 'year', 'container', 'doi', 'url', 'version', 'peer_reviewed', 'peer_review_basis', 'licence', 'licence_url', 'open_access'];
const sourceEntry = (record, id, today) => canonicalEntry({ format: 1, type: 'Source', id, ...Object.fromEntries(FIELDS.filter((name) => record[name] !== undefined).map((name) => [name, record[name]])), as_of: today });

const same = (a, b) => (a === undefined && b === undefined) || (a !== undefined && b !== undefined && canonical(a).text.toLowerCase() === canonical(b).text.toLowerCase());
// A difference of one kelvin is a difference of one degree Celsius, and every
// temperature in the graph is a difference.
const unit = (value) => canonical(value).text.replace(/^K(?=$|[^a-zA-Z])/, '°C');

/**
 * How a new claim stands to an existing one that a model named as the same
 * quantity. The rule is that of knowledge/README.md and is applied by
 * arithmetic. Unless unit, baseline, period and conditions agree there is no
 * link, only a remark for the reader.
 * @returns {relation: 'supports' | 'contrasts_with' | null, reason}
 */
export function relate(claim, other) {
	const [a, b] = [claim.quantity, other.quantity];
	const none = (reason) => ({ relation: null, reason });
	if (!a || !b) return none('one of them has no quantity');
	if (!claim.about.some((id) => other.about.includes(id))) return none('they are not about the same subject');
	if (unit(a.unit) !== unit(b.unit)) return none(`the units differ: ${a.unit} and ${b.unit}`);
	for (const field of ['baseline', 'period', 'conditions']) {
		if (!same(a[field], b[field])) return none(`the ${field} ${field === 'conditions' ? 'differ' : 'differs'}: "${a[field] ?? 'not stated'}" and "${b[field] ?? 'not stated'}"`);
	}
	const range = b.ranges?.[0];
	if (!range) return none('the existing claim gives no range to compare with');
	const low = range.low ?? -Infinity;
	const high = range.high ?? Infinity;
	const theirs = `${rangeText(range)} ${b.unit} (${range.meaning})`;
	if (a.value !== undefined) {
		const inside = a.value >= low && a.value <= high;
		return { relation: inside ? 'supports' : 'contrasts_with', reason: `${a.value} lies ${inside ? 'inside' : 'outside'} ${theirs}` };
	}
	const own = a.ranges[0];
	const [from, to] = [own.low ?? -Infinity, own.high ?? Infinity];
	if (from >= low && to <= high) return { relation: 'supports', reason: `${rangeText(own)} lies inside ${theirs}` };
	if (to < low || from > high) return { relation: 'contrasts_with', reason: `${rangeText(own)} does not overlap ${theirs}` };
	return none(`${rangeText(own)} overlaps ${theirs} in part`);
}

/**
 * @param input {record, preprint?, claims, known, retired (ids), today, evidence_basis, text_of?}
 *   text_of  'preprint' if the text that was read is that of the preprint: then it
 *            is the source of every claim
 * @returns {entries, source_id, text_source_id, claims: [{id, entry, context?, snippet, quote_stored, check_result}], relations}
 */
export function assemble({ record, preprint, claims, known, retired = [], today, evidence_basis, text_of = 'record' }) {
	const taken = new Set([...known.map((entry) => entry.id), ...retired]);
	const index = new Map(known.map((entry) => [entry.id, entry]));
	const sourceId = freeId(sourceIdBase(record), taken);
	const source = sourceEntry(record, sourceId, today);
	const entries = [source];
	if (preprint) entries.push({ ...sourceEntry(preprint, freeId(`${cut(sourceId, 65)}-preprint`, taken), today), is_preprint_of: [sourceId] });
	const [from, fromId] = text_of === 'preprint' ? [preprint, entries[1].id] : [record, sourceId];
	index.set(sourceId, source);
	const relations = [];
	const made = claims.map((claim) => {
		const links = { supports: [], contrasts_with: [] };
		for (const id of claim.same_quantity_as) {
			const other = index.get(id);
			if (other?.type !== 'Claim') continue;
			const { relation, reason } = relate(claim, other);
			if (relation) links[relation].push(id);
			relations.push({ statement: claim.statement, other: id, protected: isProtectedClaim(other, (key) => index.get(key)), relation, reason });
		}
		const quote = claim.grounding.snippet;
		const stored = mayStoreQuote(from.licence) && textProblem(quote, 400) === null;
		const id = freeId(`${cut(sourceId, 44)}-${claim.first_about}`, taken);
		for (const row of relations) if (row.statement === claim.statement) row.claim = id;
		const entry = canonicalEntry({
			format: 1,
			type: 'Claim',
			id,
			statement: claim.statement,
			basis: claim.basis,
			...(claim.quantity && { quantity: claim.quantity }),
			status: 'current',
			as_of: from.revised ?? from.date,
			// The checks here compare with the text, but no person has.
			verification: 'to-verify',
			supported_by: [{ source: fromId, locator: claim.grounding.locator, evidence_basis, ...(stored && { quote }) }],
			about: claim.about,
			...(links.contrasts_with.length > 0 && { contrasts_with: links.contrasts_with }),
			...(links.supports.length > 0 && { supports: links.supports })
		});
		return { id, entry, context: claim.grounding.context && locatorOf(claim.grounding.context), snippet: quote, quote_stored: stored, check_result: claim.check_result ?? 'not-run' };
	});
	return { entries: [...entries, ...made.map((claim) => canonicalEntry(claim.entry))], source_id: sourceId, text_source_id: fromId, claims: made, relations: relations.map(({ statement, ...row }) => row) };
}
