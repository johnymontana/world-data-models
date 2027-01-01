// The deterministic check: what is claimed has to stand in the text. It does
// not trust the model for anything, the place of the snippet included.

import { textProblem } from '../../knowledge/core/index.mjs';
import { findSnippet, namesMissing, numbersMissing, quantityMissing } from './numbers.mjs';

export const MAX_SNIPPET_WORDS = 40;
/** The same in characters, for text that is written without spaces. */
export const MAX_SNIPPET_CHARS = 600;
/** Shorter snippets occur anywhere and prove nothing. */
export const MIN_SNIPPET_CHARS = 20;
/** More than this share of the claims failing a check means the answer as a whole is not to be trusted. */
export const MAX_FAILED_SHARE = 1 / 3;

const words = (text) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
const locatorPart = (value, max) => (value !== undefined && textProblem(value, max) === null ? value : undefined);

/** Where a reader finds a block: from the structure of the text, not from the model. */
export function locatorOf(block) {
	const parts = { section: locatorPart(block.section, 200), table: locatorPart(block.table, 60), figure: locatorPart(block.figure, 60), page: locatorPart(block.page, 40) };
	const locator = Object.fromEntries(Object.entries(parts).filter(([, value]) => value));
	return Object.keys(locator).length > 0 ? locator : { section: `Paragraph ${block.n} of the text as it was read` };
}

/** The paragraph a snippet stands in: the one the model names if it is there, else the first that has it. */
export function findPlace(document, snippet, paragraph) {
	if (typeof snippet !== 'string' || snippet.trim().length < MIN_SNIPPET_CHARS) return { problem: 'its snippet is too short to prove anything' };
	const tooLong = { problem: `its snippet is longer than ${MAX_SNIPPET_WORDS} words` };
	if (words(snippet) > MAX_SNIPPET_WORDS) return tooLong;
	const named = document.blocks.find((block) => block.n === paragraph);
	for (const block of named ? [named, ...document.blocks] : document.blocks) {
		const found = findSnippet(block.text, snippet);
		// What is kept is the passage of the source, so that is what is measured. It may
		// be a few words longer than the snippet where that would have cut a number.
		if (found) return words(found.text) > MAX_SNIPPET_WORDS + 4 || found.text.length > MAX_SNIPPET_CHARS ? tooLong : { block, found };
	}
	return { problem: 'its snippet does not occur in the source' };
}

/**
 * Check one claim against the document.
 * @returns {ok: true, snippet (the source's own characters), block, locator} or {ok: false, reason}
 */
export function groundClaim(claim, document) {
	const { block, found, problem } = findPlace(document, claim.snippet, claim.paragraph);
	if (problem) return { ok: false, reason: problem };
	if (claim.quantity) {
		const missing = quantityMissing(claim.quantity, found.text);
		if (missing.length > 0) return { ok: false, reason: `its snippet does not state ${missing.join(', ')}` };
	}
	const second = document.blocks.find((item) => item.n === claim.context_paragraph && item !== block);
	const loose = numbersMissing(claim.statement, `${block.text}\n${second?.text ?? ''}`);
	if (loose.length > 0) return { ok: false, reason: `the paragraph does not state ${loose.join(', ')}, which the statement gives` };
	const context = [claim.quantity?.baseline, claim.quantity?.period, claim.quantity?.conditions, ...(claim.quantity?.ranges ?? []).map((range) => range.meaning)].filter(Boolean).join(' ; ');
	const all = document.blocks.map((item) => item.text).join('\n');
	const strange = context ? numbersMissing(context, all) : [];
	if (strange.length > 0) return { ok: false, reason: `the source nowhere states ${strange.join(', ')}, which the baseline, period, conditions or range give` };
	const unknown = namesMissing(`${claim.statement} ; ${context}`, all);
	if (unknown.length > 0) return { ok: false, reason: `the source nowhere mentions ${unknown.join(', ')}` };
	return { ok: true, snippet: found.text.replace(/\s+/g, ' ').trim(), start: found.start, block, ...(second && { context: second }), locator: locatorOf(block) };
}

/** True if so many of the claims failed that the rest should not be used either. */
export const tooManyFailed = (failed, total) => failed >= 2 && failed / total > MAX_FAILED_SHARE;
