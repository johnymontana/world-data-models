// The whole intake in order. It reads, asks and decides; it writes nothing. The
// host passes in everything that reaches outside and does with the result what
// its user has agreed to.

import { classifyChange, compareEntries, entryPath, formatEntry, locatorText, sha256Hex, validateEntries } from '../../knowledge/core/index.mjs';
import { offeredEntries } from './answer.mjs';
import { assemble } from './assemble.mjs';
import { IntakeError } from './errors.mjs';
import { check, extract, planCalls } from './extract.mjs';
import { locatorOf } from './ground.mjs';
import { findText, versionOfText } from './locate.mjs';
import { titleWords } from './plain.mjs';
import { PROMPT_VERSION } from './prompts.mjs';
import { claimRow } from './report.mjs';
import { readDoi, resolve } from './resolve.mjs';

export const TOOL_VERSION = `1, prompts ${PROMPT_VERSION}`;

const items = (entries) => entries.map((entry) => ({ path: entryPath(entry), text: formatEntry(entry), entry }));
const shown = ({ abstract, locations, relations, family, ...record }) => ({ ...record, relations });

/**
 * Run the intake for one DOI.
 *
 * @param input    the DOI as a person gave it
 * @param options
 *   known      every entry of the graph, and of the local library if there is one
 *   retired    ids that may not be used again
 *   host       {fetch, readUrl?, pdfToText?, now?, sleep?}; see docs/features/paper-intake.md
 *   provider   from `createProvider` or `crossProvider`, or anything with the same
 *              interface. Left out, only the source itself is recorded
 *   models     {extract?, check?} to use in place of the defaults
 *   check      false to leave out the independent check
 *   text       {text, format?, url?}: the text of the work, if the caller has it
 *   confirm    async ({source, doubts}) => true, false or {kind}: a person looks
 *              at what was found before anything is read or paid for
 *   local      {library, replaces?} when the entries are for a user's own library
 *   dryRun     stop before the first model call
 *   limits     {maxChars, maxCalls} of the extraction
 *   onProgress ({stage, message})
 * @returns a plain object; `status` says how it ended. Problems of the input, the
 *          network or a model are a status, not an exception.
 */
export async function runIntake(input, options) {
	const now = options.host.now ?? (() => new Date().toISOString());
	const host = { ...options.host, now, sleep: options.host.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))) };
	const result = { format: 1, tool_version: TOOL_VERSION, status: 'failed' };
	try {
		await run(input, { ...options, host, today: now().slice(0, 10) }, result);
	} catch (error) {
		if (!(error instanceof IntakeError)) throw error;
		const partial = error.partial ?? {};
		if (partial.removed) result.removed = [...(result.removed ?? []), ...partial.removed];
		result.status = error.code === 'waiting-for-answer' ? 'waiting' : 'failed';
		result.error = { code: error.code, message: error.message };
		for (const name of ['entries', 'claims', 'relations']) delete result[name];
	}
	result.finished_at = now();
	return result;
}

async function run(input, { known, retired = [], host, today, provider, models = {}, check: wantCheck = true, text: supplied, confirm, local, dryRun, limits, onProgress = () => {} }, result) {
	// What an import of the same paper left behind is about to be replaced, so it
	// neither stops the run nor is offered as something to link to.
	if (local?.replaces) known = known.filter((entry) => !local.replaces.includes(entry.id));

	// 1. What is it?
	onProgress({ stage: 'resolve', message: 'Looking the DOI up' });
	result.doi_requested = readDoi(input);
	const found = await resolve(result.doi_requested, { fetch: host.fetch, sleep: host.sleep, today, known });
	result.doi = found.doi;
	if (found.record) result.source = shown(found.record);
	if (found.status !== 'new') {
		result.status = found.status;
		if (found.id) result.known_id = found.id;
		if (found.status === 'known' && found.preprint) result.not_done = [`The preprint ${found.preprint.doi} is not recorded; its published version is already in the graph`];
		return;
	}
	const { record, preprint } = found;
	const title = titleWords(record.title).join(' ');
	for (const entry of known) {
		if (entry.type === 'Source' && titleWords(entry.title).join(' ') === title) record.notes.push(`The graph has ${entry.id}${entry.version ? `, version ${entry.version},` : ''} with the same title and another DOI. Decide whether this one supersedes it`);
	}
	for (const doi of record.relations.newer) record.notes.push(`The registry names a newer version: ${doi}`);
	for (const doi of record.relations.preprints) {
		const entry = known.find((item) => item.type === 'Source' && item.doi === doi);
		if (entry) record.notes.push(`The graph has the preprint of this work as ${entry.id}. Its entry needs a link to this one`);
	}
	// The record whose text is read, and to which every statement is attributed.
	let from = record;
	if (supplied) {
		const version = versionOfText(supplied, record, preprint);
		if (version.of === null) throw new IntakeError('wrong-text', `The text that was supplied is that of the preprint ${version.other}, and the published article was asked for. Their numbers may differ. Run the intake with the DOI of the preprint to record what the preprint says`);
		if (version.of === 'preprint') {
			from = preprint;
			record.doubts.push(`The text that was supplied ${version.sure ? 'is' : 'does not say which version it is and is taken to be'} that of the preprint ${preprint.doi}. What it says is recorded as the preprint's and not as the article's, whose numbers may differ`);
		} else if (!version.sure) record.doubts.push('The text that was supplied does not name its DOI. Look whether it is this version of the work and not a preprint or a draft');
	}
	if (confirm) {
		const answer = await confirm({ source: result.source, doubts: record.doubts });
		if (answer === false) throw new IntakeError('declined');
		// A person may correct the kind, but not turn a source into an assessment.
		if (typeof answer === 'object' && answer?.kind && answer.kind !== record.kind) {
			if (answer.kind === 'assessment-report' || record.kind === 'assessment-report') throw new IntakeError('declined', 'Which works are assessment reports is decided by the reviewed list and cannot be chosen');
			record.kind = answer.kind;
			record.peer_reviewed = answer.kind === 'preprint' ? 'no' : 'unknown';
			delete record.peer_review_basis;
			record.notes.push('The kind was chosen by the person who ran the import');
		}
		result.source = shown(record);
	}

	// 2. What does it say?
	onProgress({ stage: 'read', message: 'Looking for a text that may be read' });
	const text = await findText(from, host, supplied);
	const { document } = text;
	result.text = {
		evidence_basis: text.evidence_basis ?? null,
		...(text.url && { url: text.url }),
		...(text.supplied && { supplied: true, of: from.doi }),
		...(text.from_registry && { from_registry: text.from_registry }),
		...(document && { format: text.format, text_sha256: text.text_sha256, retrieved_at: text.retrieved_at, licence: from.licence, characters: document.blocks.reduce((sum, block) => sum + block.text.length, 0), references_chars: document.dropped.references }),
		tried: text.tried
	};
	const offered = offeredEntries(known);
	if (dryRun) {
		const plan = document ? planCalls(document, limits) : { calls: [], dropped: [] };
		result.plan = { calls: plan.calls.length, chars: plan.calls.flat().reduce((sum, block) => sum + block.text.length, 0) };
		result.text.dropped = plan.dropped;
		result.status = 'dry-run';
		return;
	}
	let claims = [];
	result.removed = [];
	const reading = Boolean(document && provider);
	if (reading) {
		const steps = provider.checkName && !wantCheck ? ['extract'] : undefined;
		const chosen = provider.chooseModels ? await provider.chooseModels(models, steps) : { extract: models.extract ?? provider.name, check: models.check ?? provider.name, notes: [] };
		result.models = { provider: provider.name, extract: chosen.extract, check: null, calls: [], notes: chosen.notes ?? [] };
		const read = await extract({ record: from, text, offered, provider, model: chosen.extract, limits, calls: result.models.calls, onProgress });
		result.models.extract = read.calls[0]?.model ?? chosen.extract;
		result.removed = read.removed;
		result.text.dropped = read.dropped;
		result.outputs = read.outputs.map((item) => {
			const entry = known.find((candidate) => candidate.type === 'Source' && ((item.doi && candidate.doi === item.doi) || (item.url && candidate.url === item.url)));
			return { ...item, ...(entry && { known_id: entry.id }) };
		}).filter((item) => item.doi !== record.doi);
		result.follow_up = read.follow_up.map(({ paragraph, ...item }) => {
			const block = document.blocks.find((candidate) => candidate.n === paragraph);
			return { ...item, ...(block && { locator: locatorText(locatorOf(block)) }) };
		});
		claims = read.claims;
		if (wantCheck && claims.length > 0) {
			if (provider.checkName) result.models.check_provider = provider.checkName;
			const checked = await check({ claims, provider, model: chosen.check, calls: result.models.calls, onProgress });
			result.models.check = checked.calls.at(-1)?.model ?? null;
			result.removed = [...result.removed, ...checked.removed];
			claims = checked.claims;
		}
	}

	// 3. What would it change?
	onProgress({ stage: 'assemble', message: 'Writing the entries and comparing them with the graph' });
	const made = assemble({ record, preprint, claims, known, retired, today, evidence_basis: text.evidence_basis, text_of: from === record ? 'record' : 'preprint' });
	const library = local?.library ?? [];
	const inLibrary = new Set(library.map((entry) => entry.id));
	const problems = validateEntries(items(made.entries), {
		reference: local ? known.filter((entry) => !inLibrary.has(entry.id)) : known,
		retired: retired.map((id) => ({ entry: { id, retired: today, reason: 'Retired.' } })),
		today,
		...(local && { local: { source: made.text_source_id, library, replaces: local.replaces ?? [] } })
	});
	if (problems.length > 0) throw new IntakeError('not-valid', `The entries do not pass the rules of the graph: ${problems.slice(0, 5).map((problem) => `${problem.field || problem.id} ${problem.message} [${problem.rule}]`).join('; ')}`);
	const after = [...known, ...made.entries];
	result.change = classifyChange(items(known), items(after));
	// An intake adds. If this ever says otherwise, the code above is wrong.
	if (!['additive', ...(record.kind === 'assessment-report' ? ['protected'] : [])].includes(result.change.class) || result.change.changed.length + result.change.removed.length > 0) throw new IntakeError('not-valid', `The entries would do more than add: ${result.change.reasons.join('; ')}`);
	result.impact = compareEntries(known, after);
	result.status = 'entries';
	result.source_id = made.source_id;
	result.claims = made.claims.map(claimRow);
	result.relations = made.relations;
	result.not_done = [
		'No person has compared the statements with the source; every claim is marked to-verify',
		...(!document ? ['No text was read, so there are no claims'] : !provider ? ['No model was called, so there are no claims'] : claims.length === 0 ? ['No claim is left, so only the source is proposed'] : []),
		...(from !== record ? ['The published article was not read; the claims are those of its preprint'] : []),
		...(text.evidence_basis === 'abstract' && reading ? ['The full text was not read'] : []),
		...(reading && claims.length > 0 && !wantCheck ? ['The independent check was not run'] : []),
		...(result.text.dropped?.length > 0 ? [`${result.text.dropped.length} parts of the text were not read`] : []),
		...(reading ? ['Calibrated confidence terms of the source are not recorded', 'Figures were not looked at, only their captions'] : []),
		...(result.outputs?.some((item) => !item.known_id) ? ['Datasets and software the work publishes were not added'] : []),
		'No scenario, model, parameter or data pack was changed'
	];
	const wasChecked = claims.length > 0 && Boolean(result.models?.check);
	const used = { provider: provider?.name ?? 'none', model: result.models?.extract ?? 'none' };
	result.provenance = {
		imported_at: host.now(),
		// The source whose text was read.
		source_id: made.text_source_id,
		...used,
		// No claim passed another provider's check if one provider did both steps,
		// nothing was checked, or the other provider rejected every claim. Omit both fields then.
		...(wasChecked && provider.checkName && { check_provider: provider.checkName, check_model: result.models.check }),
		tool_version: TOOL_VERSION,
		evidence_basis: text.evidence_basis ?? 'abstract',
		// Without a text, the registry's record is all that was used.
		text_sha256: text.text_sha256 ?? (await sha256Hex(JSON.stringify(result.source))),
		check_result: wasChecked ? 'passed' : 'not-run',
		user_confirmed: Boolean(confirm)
	};
	result.entries = made.entries;
}
