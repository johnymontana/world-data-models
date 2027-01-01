// The shape of a model's answer, and the check of it. A provider's promise to
// follow a schema is not relied on: whatever comes back is checked here as if a
// stranger had typed it.

import { CLAIM_BASES, compareText, entryTitle, quantityInContext, textProblem } from '../../knowledge/core/index.mjs';
import { canonical } from './numbers.mjs';
import { oneLine } from './plain.mjs';

export const MAX_CLAIMS = 12;
const MAX_OUTPUTS = 10;
const MAX_FOLLOW_UPS = 10;
const ABOUT = ['Concept', 'Variable', 'Scenario', 'ScenarioSet', 'Model'];
export const FOLLOW_UPS = ['scenario', 'model', 'parameter', 'dataset', 'concept', 'other'];

/** What a claim may be linked to: the only ids a model ever sees or may return. */
export function offeredEntries(known) {
	const pick = (types) => known.filter((entry) => types.includes(entry.type)).sort((a, b) => compareText(a.id, b.id));
	return {
		subjects: pick(ABOUT).map((entry) => ({ id: entry.id, type: entry.type, name: entryTitle(entry), ...(entry.aliases && { aliases: entry.aliases }), ...(entry.unit && { unit: entry.unit }) })),
		claims: pick(['Claim']).filter((claim) => claim.status === 'current' && claim.quantity).map((claim) => ({ id: claim.id, about: claim.about, statement: claim.statement, quantity: quantityInContext(claim.quantity) }))
	};
}

const object = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const string = { type: 'string' };
const orNull = (type) => ({ type: [type, 'null'] });
const oneOf = (values) => (values.length > 0 ? { type: 'string', enum: values } : string);

/**
 * The schema of the extraction. It uses only what both providers' structured
 * outputs accept: every property required, null for what is missing, no number
 * limits. Limits are in the prompt and enforced below.
 */
export function extractionSchema({ subjects, claims }, { assessment = false } = {}) {
	return object({
		claims: {
			type: 'array',
			items: object({
				paragraph: { type: 'integer' },
				context_paragraph: orNull('integer'),
				snippet: string,
				statement: string,
				quantity: {
					anyOf: [
						object({
							value: orNull('number'),
							ranges: { type: 'array', items: object({ meaning: string, low: orNull('number'), high: orNull('number') }) },
							baseline: orNull('string'),
							period: orNull('string'),
							conditions: orNull('string'),
							unit: string
						}),
						{ type: 'null' }
					]
				},
				about: { type: 'array', items: oneOf(subjects.map((entry) => entry.id)) },
				same_quantity_as: { type: 'array', items: oneOf(claims.map((entry) => entry.id)) },
				basis: oneOf(CLAIM_BASES.filter((basis) => assessment || basis !== 'assessed'))
			})
		},
		outputs: { type: 'array', items: object({ name: string, doi: orNull('string'), url: orNull('string'), version: orNull('string'), paragraph: { type: 'integer' }, kind: oneOf(['dataset', 'software']) }) },
		follow_up: { type: 'array', items: object({ note: string, paragraph: { type: 'integer' }, kind: oneOf(FOLLOW_UPS) }) }
	});
}

export const checkSchema = object({ verdicts: { type: 'array', items: object({ claim: { type: 'integer' }, difference: orNull('string'), verdict: oneOf(['yes', 'no', 'unclear']) }) } });

const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value);

/** The first way a value departs from a schema of the kind used here, or null. */
export function schemaProblem(schema, value, where = 'the answer') {
	if (schema.anyOf) {
		const problems = schema.anyOf.map((option) => schemaProblem(option, value, where));
		return problems.includes(null) ? null : problems[0];
	}
	const type = typeOf(value);
	const allowed = [schema.type].flat();
	if (!allowed.includes(type) && !(type === 'integer' && allowed.includes('number'))) return `${where} is ${type}, not ${allowed.join(' or ')}`;
	if (type === 'number' || type === 'integer') return Number.isFinite(value) ? null : `${where} is not a number`;
	if (schema.enum && !schema.enum.includes(value)) return `${where} is not one of the allowed values`;
	if (type === 'array') {
		for (const [i, item] of value.entries()) {
			const problem = schemaProblem(schema.items, item, `${where}[${i}]`);
			if (problem) return problem;
		}
	}
	if (type === 'object') {
		const missing = schema.required.find((name) => !Object.hasOwn(value, name));
		if (missing) return `${where} has no ${missing}`;
		if (Object.keys(value).some((name) => !Object.hasOwn(schema.properties, name))) return `${where} has a field that was not asked for`;
		for (const [name, part] of Object.entries(schema.properties)) {
			const problem = schemaProblem(part, value[name], `${where}.${name}`);
			if (problem) return problem;
		}
	}
	return null;
}

/** Parse an answer and check its outline. Returns {answer} or {problem}. Items are checked one by one later. */
export function readAnswer(text, schema) {
	if (typeof text !== 'string' || text.length > 400000) return { problem: 'the answer is longer than any answer should be' };
	let answer;
	try {
		answer = JSON.parse(text);
	} catch {
		return { problem: 'the answer is not JSON' };
	}
	if (typeOf(answer) !== 'object') return { problem: 'the answer is not an object' };
	for (const name of schema.required) if (!Array.isArray(answer[name])) return { problem: `the answer has no list of ${name}` };
	return { answer };
}

// Every claim of an answer is compared with the same text; prepare it once.
let prepared = {};
function searchable(source) {
	if (prepared.source !== source) prepared = { source, text: canonical(source).text.toLowerCase() };
	return prepared.text;
}

/** How many words in a row the statement takes from the source. */
function copiedRun(statement, source) {
	const words = statement.split(/\s+/);
	const hay = searchable(source);
	let best = 0;
	for (let from = 0; from < words.length; from++) {
		while (from + best < words.length && hay.includes(canonical(words.slice(from, from + best + 1).join(' ')).text.toLowerCase())) best++;
	}
	return best;
}
/** A statement is the project's own wording: a longer run than this is a quotation. */
export const MAX_COPIED_WORDS = 14;
/** No word is longer. Without this, a sentence without its spaces would count as one. */
const MAX_WORD_CHARS = 60;

/** Something readable to call an item that could not be used. Plain, short, and never more than that. */
export const nameOf = (item) => oneLine(typeof item?.statement === 'string' ? item.statement : typeof item?.name === 'string' ? item.name : 'an item without a statement').slice(0, 200);

/**
 * One claim of the answer as the fields of an entry, or the reason it cannot be one.
 * @param source  the whole text that was read: what a model says about the place
 *                of a passage is not relied on
 * @returns {claim: {statement, basis, quantity?, about, same_quantity_as, snippet, paragraph}} or {reason}
 */
export function readClaim(item, schema, source) {
	const problem = schemaProblem(schema.properties.claims.items, item, 'the claim');
	if (problem) return { reason: problem };
	const limits = [['statement', item.statement, 600]];
	let quantity;
	if (item.quantity) {
		const { value, ranges, unit, baseline, period, conditions } = item.quantity;
		if (ranges.length > 6) return { reason: 'it has more than six ranges' };
		const kept = ranges.map(({ low, high, meaning }) => ({ ...(low !== null && { low }), ...(high !== null && { high }), meaning }));
		if (kept.some((range) => range.low === undefined && range.high === undefined)) return { reason: 'a range has no ends' };
		if (kept.some((range) => range.low > range.high)) return { reason: 'a range has its ends the wrong way round' };
		if (value === null && kept.length === 0) return { reason: 'its quantity has neither a value nor a range' };
		quantity = { ...(value !== null && { value }), ...(kept.length > 0 && { ranges: kept }), unit, ...(baseline !== null && { baseline }), ...(period !== null && { period }), ...(conditions !== null && { conditions }) };
		limits.push(['unit', unit, 60], ['baseline', quantity.baseline, 120], ['period', quantity.period, 120], ['conditions', quantity.conditions, 300], ...kept.map((range) => ['meaning of a range', range.meaning, 120]));
	}
	for (const [name, value, max] of limits) {
		const bad = value === undefined ? null : textProblem(value, max);
		if (bad) return { reason: `its ${name} ${bad}` };
	}
	if (item.about.length === 0) return { reason: 'it is about nothing in the graph' };
	for (const [name, value] of [['statement', item.statement], ['conditions', quantity?.conditions]]) {
		if (value?.split(/\s+/).some((word) => word.length > MAX_WORD_CHARS)) return { reason: `its ${name} has a word of more than ${MAX_WORD_CHARS} characters` };
		if (source && value && copiedRun(value, source) > MAX_COPIED_WORDS) return { reason: `its ${name} copies more than ${MAX_COPIED_WORDS} words in a row from the source` };
	}
	const ids = (list) => [...new Set(list)].sort(compareText);
	return { claim: { statement: item.statement, basis: item.basis, ...(quantity && { quantity }), about: ids(item.about), first_about: item.about[0], same_quantity_as: ids(item.same_quantity_as), snippet: item.snippet, paragraph: item.paragraph, ...(item.context_paragraph !== null && { context_paragraph: item.context_paragraph }) } };
}

export const LIMITS = { claims: MAX_CLAIMS, outputs: MAX_OUTPUTS, follow_up: MAX_FOLLOW_UPS };
