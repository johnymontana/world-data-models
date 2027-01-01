// The two model steps. Both treat the answer as untrusted input.

import { LIMITS, checkSchema, extractionSchema, nameOf, readAnswer, readClaim, schemaProblem } from './answer.mjs';
import { IntakeError } from './errors.mjs';
import { groundClaim, tooManyFailed } from './ground.mjs';
import { findSnippet } from './numbers.mjs';
import { fieldText, oneLine } from './plain.mjs';
import { CHECK_SYSTEM, EXTRACT_SYSTEM, checkPrompt, extractPrompt } from './prompts.mjs';
import { normaliseDoi, sha256Hex, urlProblem } from '../../knowledge/core/index.mjs';

/** About 60,000 tokens: far below what the models read, and a bill one can foresee. */
export const MAX_CHARS_PER_CALL = 240000;
export const MAX_EXTRACT_CALLS = 3;
/**
 * How many answers one call may cost: an answer that cannot be used is asked for
 * once more. With the check, a run is billed for at most
 * (MAX_EXTRACT_CALLS + 1) * MAX_REPLIES answers.
 */
export const MAX_REPLIES = 2;

const RANK = [/abstract|summary|conclusion|discussion|result|finding/i, null, /method|data|introduction|background|appendix|supplement|availability|materials/i];
const rank = (section) => (RANK[0].test(section) ? 0 : RANK[2].test(section) ? 2 : 1);

const withoutHeading = (blocks) => {
	const [first, last] = [blocks[0].page, blocks.at(-1).page];
	return first ? `text on ${first === last ? `page ${first}` : `pages ${first} to ${last}`}` : 'text without a heading';
};

/**
 * Divide a document into calls along its sections. If it needs more calls than
 * allowed, abstract, results and conclusions are kept first, and what is left
 * out is named.
 * @returns {calls: [blocks], dropped: [{section, chars}]}
 */
export function planCalls(document, { maxChars = MAX_CHARS_PER_CALL, maxCalls = MAX_EXTRACT_CALLS } = {}) {
	const sections = [];
	for (const block of document.blocks) {
		const name = block.section ?? '';
		const last = sections.at(-1);
		const size = block.text.length + 40;
		// A section longer than a call is divided between paragraphs.
		if (!last || last.name !== name || last.size + size > maxChars) sections.push({ name, size, blocks: [block] });
		else {
			last.blocks.push(block);
			last.size += size;
		}
	}
	const pack = (list) => {
		const calls = [];
		let room = 0;
		for (const section of list) {
			if (section.size > room) {
				calls.push([]);
				room = maxChars;
			}
			calls.at(-1).push(...section.blocks);
			room -= section.size;
		}
		return calls;
	};
	const fits = (section) => section.size <= maxChars;
	let kept = [];
	for (const section of sections.filter(fits).map((section, i) => ({ section, i })).sort((a, b) => rank(a.section.name) - rank(b.section.name) || a.i - b.i).map(({ section }) => section)) {
		const next = sections.filter((item) => item === section || kept.includes(item));
		if (pack(next).length <= maxCalls) kept = next;
	}
	const dropped = sections.filter((section) => !kept.includes(section)).map((section) => ({ section: section.name || withoutHeading(section.blocks), chars: section.size }));
	return { calls: pack(kept), dropped };
}

/**
 * Call the model; once more if what comes back is not the JSON that was asked
 * for, or broke off. Every answer that was sent is billed, so every one is
 * counted in `calls`, also when the run fails.
 */
async function ask(provider, request, calls) {
	const entry = { step: request.step, model: request.model, usage: [] };
	calls.push(entry);
	for (let attempt = 1; ; attempt++) {
		let problem;
		try {
			const reply = await provider.call(request);
			entry.usage.push(reply.usage);
			entry.model = reply.model;
			const { answer, problem: wrong } = readAnswer(reply.text, request.schema);
			if (answer) return answer;
			problem = new IntakeError('model-output', `The model ${request.model} did not return what was asked for: ${wrong}`);
		} catch (error) {
			if (!(error instanceof IntakeError)) throw error;
			if (error.usage) entry.usage.push(error.usage);
			if (!error.again) throw error;
			problem = error;
		}
		// A file does not change when it is read again.
		if (attempt >= MAX_REPLIES || provider.name === 'file') throw problem;
	}
}

/**
 * Extract and ground.
 * @param calls  a list that every call is added to as it is made
 * @returns {claims: [{...claim, grounding}], removed: [{statement, reason, step}], outputs, follow_up, calls: [{step, model, usage}], dropped}
 */
export async function extract({ record, text, offered, provider, model, limits, calls = [], onProgress = () => {} }) {
	const { document, evidence_basis } = text;
	const { calls: parts, dropped } = planCalls(document, limits);
	const schema = extractionSchema(offered, { assessment: record.kind === 'assessment-report' });
	const mark = text.text_sha256.slice(0, 12);
	const answers = [];
	for (const [i, blocks] of parts.entries()) {
		onProgress({ stage: 'extract', message: `Reading the text${parts.length > 1 ? `, part ${i + 1} of ${parts.length}` : ''}` });
		const prompt = extractPrompt({ record, blocks, offered, basis: evidence_basis, mark, part: parts.length > 1 ? { number: i + 1, of: parts.length } : undefined });
		answers.push(await ask(provider, { step: 'extract', model, system: EXTRACT_SYSTEM, prompt, schema, schemaName: 'source_extraction', maxTokens: 32000, effort: 'high' }, calls));
	}
	const removed = [];
	// The best of every part first, then the second best of each.
	const items = Array.from({ length: Math.max(0, ...answers.map((answer) => answer.claims.length)) }, (_, i) => answers.map((answer) => answer.claims[i])).flat().filter((item) => item !== undefined);
	const claims = [];
	const whole = document.blocks.map((block) => block.text).join('\n');
	let checked = 0;
	let failed = 0;
	for (const item of items) {
		if (checked === LIMITS.claims) {
			removed.push({ statement: nameOf(item), reason: `more than ${LIMITS.claims} claims were returned`, step: 'limit' });
			continue;
		}
		const same = claims.some((claim) => claim.snippet === item?.snippet && JSON.stringify(claim.raw_quantity) === JSON.stringify(item?.quantity));
		if (same) {
			removed.push({ statement: nameOf(item), reason: 'the same as another claim', step: 'limit' });
			continue;
		}
		checked++;
		const { claim, reason } = readClaim(item, schema, whole);
		const grounding = claim ? groundClaim(claim, document) : { ok: false, reason };
		if (grounding.ok) claims.push({ ...claim, raw_quantity: item.quantity, grounding });
		else {
			failed++;
			removed.push({ statement: nameOf(item), reason: grounding.reason, step: claim ? 'grounding' : 'schema' });
		}
	}
	const result = { claims, removed, calls, dropped, sections_read: parts.length, ...readRest(answers, document, schema) };
	if (tooManyFailed(failed, checked)) throw new IntakeError('not-grounded', `${failed} of ${checked} claims could not be found in the source, so none is used`, { partial: result });
	return result;
}

// Outputs and notes are for the report only. Nothing in the graph is made of them.
function readRest(answers, document, schema) {
	const all = (name) => answers.flatMap((answer) => answer[name]);
	const valid = (name) => all(name).filter((item) => schemaProblem(schema.properties[name].items, item) === null);
	const text = document.blocks.map((block) => block.text).join('\n');
	const states = (value) => value !== null && findSnippet(text, value) !== null;
	const outputs = [];
	for (const item of valid('outputs')) {
		const name = fieldText(item.name, 200);
		const doi = item.doi && normaliseDoi(item.doi);
		if (!name || outputs.length >= LIMITS.outputs || outputs.some((other) => other.name === name || (doi && other.doi === doi))) continue;
		outputs.push({
			kind: item.kind,
			name,
			// An address the text does not hold was made up.
			...(doi && text.toLowerCase().includes(doi) && { doi }),
			...(item.url && urlProblem(item.url) === null && states(item.url) && { url: item.url }),
			...(item.version && fieldText(item.version, 60) && states(item.version) && { version: fieldText(item.version, 60) })
		});
	}
	const notes = valid('follow_up').map((item) => ({ kind: item.kind, note: fieldText(item.note, 400), paragraph: document.blocks.some((block) => block.n === item.paragraph) ? item.paragraph : undefined })).filter((item) => item.note).slice(0, LIMITS.follow_up);
	return { outputs, follow_up: notes };
}

/**
 * Ask a second model whether the source says each claim. Only a clear yes passes.
 * @returns {claims, removed, calls}
 */
export async function check({ claims, provider, model, calls = [], onProgress = () => {} }) {
	if (claims.length === 0) return { claims, removed: [], calls };
	onProgress({ stage: 'check', message: `Checking ${claims.length} statements against their passages` });
	const items = claims.map((claim) => ({ claim, snippet: claim.grounding.snippet, start: claim.grounding.start, block: claim.grounding.block, context: claim.grounding.context }));
	const mark = (await sha256Hex(JSON.stringify(items.map(({ claim, snippet }) => [claim.statement, snippet])))).slice(0, 12);
	const answer = await ask(provider, { step: 'check', model, system: CHECK_SYSTEM, prompt: checkPrompt({ items, mark }), schema: checkSchema, schemaName: 'claim_check', maxTokens: 16000, effort: 'medium' }, calls);
	const verdicts = new Map();
	for (const item of answer.verdicts) {
		if (schemaProblem(checkSchema.properties.verdicts.items, item) !== null) continue;
		// Two verdicts on one claim: the less favourable one counts.
		if (!verdicts.has(item.claim) || item.verdict !== 'yes') verdicts.set(item.claim, item);
	}
	const passed = [];
	const removed = [];
	claims.forEach((claim, i) => {
		const verdict = verdicts.get(i + 1);
		if (verdict?.verdict === 'yes') return passed.push({ ...claim, check_result: 'passed' });
		const why = verdict ? `the check says ${verdict.verdict === 'no' ? 'the source does not say this' : 'the passage is not enough to tell'}` : 'the check gave no verdict';
		const difference = verdict?.difference ? fieldText(oneLine(verdict.difference).slice(0, 300), 300) : null;
		return removed.push({ statement: claim.statement, reason: difference ? `${why}: ${difference}` : why, step: 'check' });
	});
	const result = { claims: passed, removed, calls };
	if (tooManyFailed(removed.length, claims.length)) throw new IntakeError('not-grounded', `The check did not confirm ${removed.length} of ${claims.length} claims, so none is used`, { partial: result });
	return result;
}
