// The rules of the knowledge graph, as pure functions over parsed entries.
// Reading files is the host's job; this runs unchanged in Node and in a browser.

import { ID_PATTERN, TYPES, isDate, linksOf, shapeProblems } from './schema.mjs';
import { RETIRED_DIR, entryPath, formatEntry, parseEntry } from './entries.mjs';
import { compareText, textProblem } from './text.mjs';

/** The id of every rule, with what it asks for. Each has a failing example in knowledge/test/cases.mjs. */
export const RULES = {
	parse: 'A file holds one JSON object',
	path: 'A file is named after its entry: <type directory>/<id>.json',
	format: 'A file is written in the canonical form, so the same entry is always the same bytes',
	schema: 'Fields, types and allowed values follow the schema of the entry type',
	order: 'Lists whose order has no meaning are in alphabetical order without repeats',
	text: 'Text is plain text within its length limit',
	'reserved-type': 'Experiment and TippingElement are reserved',
	'id-unique': 'An id names one entry, across all types',
	'id-retired': 'A retired id is never used again',
	future: 'No date lies in the future; a publication year may be the next one',
	link: 'Every link points to an entry that exists and has an allowed type',
	cycle: 'Nothing updates, supersedes or succeeds itself, directly or in a circle',
	'claim-source': 'A claim has at least one source, each named once and with a place in it',
	quantity: 'A quantity has a value or a range, with a unit and what each range means',
	status: 'A superseded claim has a claim that updates it',
	'doi-syntax': 'DOIs are in normal form',
	'doi-duplicate': 'A DOI names one source',
	'doi-required': 'Literature has a DOI; a dataset or software may have an address and a version instead',
	'peer-review': 'Peer review is stated with how it is known, or as unknown; a preprint is not peer reviewed',
	unsourced: 'Descriptive text names the source it comes from, or the entry is marked as a placeholder',
	relation: 'A claim supports another or contrasts with it, not both',
	'assessed-basis': 'Only what an assessment report states may be called assessed',
	'assessed-protected': 'Only an assessment report may update, supersede or contest a claim from an assessment report, or the report itself; a local import never may',
	'dataset-manifest': 'A dataset points to a pack manifest in this repository that names one of its sources, with the same version, and states the same licences for its files',
	'import-source': 'Every claim of a local import comes from the one source whose text was read'
};

const asList = (value) => (Array.isArray(value) ? value : []);

/** Turn files into items: {path, text, entry} or {path, text, error}. */
export function readFiles(files) {
	return files.map(({ path, text }) => {
		try {
			return { path, text, entry: parseEntry(text) };
		} catch (error) {
			return { path, text, error: error.message };
		}
	});
}

/** True if every source of the claim is an assessment report. */
export function isAssessmentBacked(claim, lookup) {
	return Array.isArray(claim.supported_by) && claim.supported_by.every((support) => lookup(support.source)?.kind === 'assessment-report');
}

/**
 * True if other evidence may only be recorded beside this claim. What counts is
 * where the claim comes from, not only what its author called it: a report's
 * observed warming is as protected with basis `observation` as with `assessed`.
 */
export const isProtectedClaim = (claim, lookup) => claim.basis === 'assessed' || isAssessmentBacked(claim, lookup);

/** True if the claim may take the place of a protected one, or contest it. */
const mayReplace = (claim, target, lookup) => isAssessmentBacked(claim, lookup) && (target.basis !== 'assessed' || claim.basis === 'assessed');

/**
 * Check entries against every rule.
 *
 * @param items    [{entry, path?, text?}] or what `readFiles` returns. The file
 *                 name and the canonical form are checked when path and text are there.
 * @param options  reference: entries that already exist and are not reported on
 *                   (the shared graph, when a browser checks a local import);
 *                 retired: parsed contents of knowledge/retired/, as items;
 *                 manifests: Map from manifest path to parsed JSON, or null if
 *                   it does not exist. Leave out to skip that one rule;
 *                 today: the date, YYYY-MM-DD (UTC), that no date may lie
 *                   after. Leave out to skip that one rule;
 *                 local: {source, library, replaces} when the entries are an
 *                   import into the local library. `source` is the id of the
 *                   source whose text was read, `library` the entries already in
 *                   the store, and `replaces` the ids of those that an earlier
 *                   import of the same source made. Adds the rules that stand in
 *                   for the owner's review: see docs/features/knowledge-format.md.
 * @returns        [{rule, id, path, field, message}], in a stable order. Empty means valid.
 */
export function validateEntries(items, { reference = [], retired = [], manifests, local, today } = {}) {
	const problems = [];
	const add = (rule, item, field, message) => problems.push({ rule, id: typeof item.entry?.id === 'string' ? item.entry.id : '', path: item.path ?? '', field, message });

	// 1. Each entry on its own.
	const sound = [];
	for (const item of items) {
		if (item.error) {
			add('parse', item, '', item.error);
			continue;
		}
		const shape = shapeProblems(item.entry);
		for (const problem of shape) add(problem.rule, item, problem.field, problem.message);
		if (shape.length > 0) continue;
		if (item.path !== undefined && item.path !== entryPath(item.entry)) add('path', item, '', `belongs in ${entryPath(item.entry)}`);
		if (item.text !== undefined && item.text !== formatEntry(item.entry)) add('format', item, '', 'is not in canonical form; run `node pipeline/knowledge/validate.mjs --fix`');
		sound.push(item);
	}

	// 2. Entries together. An entry with a broken shape is left out, so that one
	// mistake is not reported again by every rule below.
	const retiredIds = new Map();
	for (const item of retired) {
		const problem = item.error ?? retiredProblem(item);
		if (problem) add('id-retired', item, '', problem);
		else {
			retiredIds.set(item.entry.id, item.entry);
			if (today && isAfter(item.entry.retired, today)) add('future', item, 'retired', `is after ${today}`);
		}
	}
	const replaced = new Set(local?.replaces ?? []);
	const kept = (local?.library ?? []).filter((entry) => !replaced.has(entry.id));
	const existing = [...reference, ...kept];
	const index = new Map(existing.map((entry) => [entry.id, entry]));
	const dois = new Map(existing.filter((entry) => entry.type === 'Source' && entry.doi).map((entry) => [entry.doi, entry.id]));
	const broken = new Set(items.filter((item) => !sound.includes(item)).map((item) => item.entry?.id));
	for (const item of sound) {
		const { entry } = item;
		if (index.has(entry.id)) add('id-unique', item, 'id', `is already the id of a ${index.get(entry.id).type}`);
		else index.set(entry.id, entry);
		if (retiredIds.has(entry.id)) add('id-retired', item, 'id', 'was retired and cannot be used again');
		if (entry.type === 'Source' && entry.doi) {
			if (dois.has(entry.doi)) add('doi-duplicate', item, 'doi', `is already the DOI of ${dois.get(entry.doi)}`);
			else dois.set(entry.doi, entry.id);
		}
	}
	const lookup = (id) => index.get(id);
	const shared = new Set(reference.map((entry) => entry.id));
	if (local) {
		if (lookup(local.source)?.type !== 'Source') add('import-source', {}, '', `${local.source} is not a source of this import, the library or the shared graph`);
		// Importing a paper again can drop an entry that another import links to.
		for (const entry of kept) {
			for (const link of linksOf(entry)) if (replaced.has(link.id) && !lookup(link.id)) add('link', { entry }, link.field, `is in the library and points to ${link.id}, which would no longer exist`);
		}
	}
	const all = [...index.values()];
	for (const item of sound) {
		const { entry } = item;
		if (today && entry.as_of && isAfter(entry.as_of, today)) add('future', item, 'as_of', `is after ${today}`);
		// Journals date an issue ahead: the year after this one is possible, no later one is.
		if (today && entry.type === 'Source' && entry.year > Number(today.slice(0, 4)) + 1) add('future', item, 'year', `is more than a year after ${today}`);
		for (const link of linksOf(entry)) {
			const target = lookup(link.id);
			if (link.id === entry.id) add('cycle', item, link.field, 'points to the entry itself');
			else if (!target) add('link', item, link.field, broken.has(link.id) ? `points to ${link.id}, which is not valid` : `points to ${link.id}, which does not exist`);
			else if (!link.to.includes(target.type)) add('link', item, link.field, `points to ${link.id}, a ${target.type}; expected ${link.to.join(' or ')}`);
		}
		for (const field of ['updates', 'supersedes', 'succeeds']) {
			if (inCircle(entry, field, lookup)) add('cycle', item, field, 'leads back to the entry itself');
		}
		if (entry.type === 'Source') checkSource(entry, lookup, (rule, field, message) => add(rule, item, field, message));
		if (entry.type === 'Claim') checkClaim(entry, lookup, all, (rule, field, message) => add(rule, item, field, message));
		if (local) checkLocal(entry, lookup, local.source, shared, (rule, field, message) => add(rule, item, field, message));
		if (entry.type === 'Dataset' && manifests) checkDataset(entry, lookup, manifests, (rule, field, message) => add(rule, item, field, message));
		const described = Object.entries(TYPES[entry.type].fields).filter(([name, spec]) => spec.describes && entry[name] !== undefined);
		if (described.length > 0 && !entry.described_in && !entry.placeholder) {
			add('unsourced', item, described[0][0], 'needs `described_in`, or `placeholder: true` until a source is found');
		}
	}
	return problems.sort((a, b) => compareText(a.path, b.path) || compareText(a.id, b.id) || compareText(a.field, b.field) || compareText(a.rule, b.rule) || compareText(a.message, b.message));
}

/**
 * True if a date, or the start of the year or month it names, is later than
 * `today`. One day is allowed: where someone writes an entry it can already be
 * tomorrow.
 */
function isAfter(date, today) {
	const limit = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString();
	return date > limit.slice(0, date.length);
}

function retiredProblem({ entry, path }) {
	if (typeof entry !== 'object' || entry === null || !ID_PATTERN.test(entry.id ?? '')) return 'needs the retired `id`';
	if (path !== undefined && path !== `${RETIRED_DIR}/${entry.id}.json`) return `belongs in ${RETIRED_DIR}/${entry.id}.json`;
	if (!isDate(entry.retired, true)) return 'needs `retired`, the date as YYYY-MM-DD';
	const reason = textProblem(entry.reason, 300);
	if (reason) return `\`reason\` ${reason}`;
	if (entry.replaced_by !== undefined && !ID_PATTERN.test(entry.replaced_by)) return '`replaced_by` must be an id';
	const extra = Object.keys(entry).find((name) => !['id', 'retired', 'reason', 'replaced_by'].includes(name));
	return extra ? `\`${extra}\` is not a field of a retired id` : null;
}

function inCircle(start, field, lookup) {
	const seen = new Set();
	const open = [...asList(start[field])].filter((id) => id !== start.id);
	while (open.length > 0) {
		const id = open.pop();
		if (id === start.id) return true;
		if (seen.has(id)) continue;
		seen.add(id);
		open.push(...asList(lookup(id)?.[field]));
	}
	return false;
}

function checkSource(source, lookup, report) {
	if (!source.doi) {
		if (source.kind !== 'dataset' && source.kind !== 'software') report('doi-required', 'doi', `a source of kind ${source.kind} needs a DOI`);
		else if (!source.url || !source.version) report('doi-required', 'doi', `a source of kind ${source.kind} without a DOI needs both \`url\` and \`version\``);
	}
	if (source.kind === 'preprint' && source.peer_reviewed !== 'no') report('peer-review', 'peer_reviewed', 'a preprint is not peer reviewed; the published version is a source of its own');
	if (source.kind !== 'preprint' && source.peer_reviewed !== 'unknown' && !source.peer_review_basis) {
		report('peer-review', 'peer_review_basis', 'say how this is known, or set `peer_reviewed` to unknown');
	}
	if (source.is_preprint_of && source.kind !== 'preprint') report('peer-review', 'is_preprint_of', 'only a preprint can be the preprint of something');
	if (source.kind !== 'assessment-report') {
		for (const id of asList(source.supersedes)) {
			if (lookup(id)?.kind === 'assessment-report') report('assessed-protected', 'supersedes', `${id} is an assessment report; only an assessment report can supersede it`);
		}
	}
}

function checkClaim(claim, lookup, all, report) {
	const sources = claim.supported_by.map((support) => support.source);
	if (new Set(sources).size !== sources.length) report('claim-source', 'supported_by', 'names a source twice; put both places in one locator');
	claim.supported_by.forEach((support, i) => {
		if (Object.keys(support.locator).length === 0) report('claim-source', `supported_by[${i}].locator`, 'needs a section, table, figure or page');
	});
	if (claim.quantity) {
		const { value, ranges } = claim.quantity;
		if (value === undefined && !ranges) report('quantity', 'quantity', 'needs a value or a range');
		asList(ranges).forEach((range, i) => {
			if (range.low === undefined && range.high === undefined) report('quantity', `quantity.ranges[${i}]`, 'needs a low or a high end');
			else if (range.low > range.high) report('quantity', `quantity.ranges[${i}]`, 'has its ends the wrong way round');
		});
	}
	const backed = isAssessmentBacked(claim, lookup);
	if (claim.basis === 'assessed' && !backed) report('assessed-basis', 'basis', 'every source of an assessed claim must be an assessment report');
	for (const id of asList(claim.updates)) {
		const target = lookup(id);
		if (target?.type === 'Claim' && isProtectedClaim(target, lookup) && !mayReplace(claim, target, lookup)) {
			report('assessed-protected', 'updates', `${id} comes from an assessment report; record this beside it with \`supports\` or \`contrasts_with\``);
		}
	}
	const linked = (field) => all.filter((other) => other.type === 'Claim' && asList(other[field]).includes(claim.id));
	if (claim.status === 'superseded' && linked('updates').length === 0) report('status', 'status', 'is superseded, but no claim updates it');
	for (const id of asList(claim.supports)) {
		if (asList(claim.contrasts_with).includes(id)) report('relation', 'supports', `${id} is also in \`contrasts_with\``);
	}
	if (claim.status === 'contested' && isProtectedClaim(claim, lookup) && !linked('contrasts_with').some((other) => mayReplace(other, claim, lookup))) {
		report('assessed-protected', 'status', 'only a claim from an assessment report can make this claim contested; other evidence is linked with `contrasts_with`');
	}
}

/** Licence names compared without regard to spaces, hyphens or case: "CC BY 4.0" is "CC-BY-4.0". */
const licenceKey = (name) => name.toLowerCase().replace(/[\s-]+/g, '-');

/** What a list, a single value or nothing holds, as a list of objects. */
const objects = (value) => (Array.isArray(value) ? value : [value]).filter((item) => typeof item === 'object' && item !== null);
const textOf = (value) => (typeof value === 'string' ? value : undefined);

/**
 * What a pack manifest states about the pack itself: its own version if it has
 * one, the licences of its own files, and the sources its files were made from.
 * Anything deeper, such as the datasets a source was made from in turn, is
 * provenance and not a statement about this pack.
 *
 * @returns {version?, licences, sources: [{doi?, url?, version?}]}
 */
export function manifestFacts(manifest) {
	const files = objects(manifest.files);
	const licences = [manifest, ...files].map((part) => textOf(part.licence?.spdx ?? part.licence)).filter(Boolean);
	const sources = [...objects(manifest.sources), ...objects(manifest.source), ...files.flatMap((file) => objects(file.source))];
	return {
		version: textOf(manifest.version),
		licences: [...new Set(licences)].sort(compareText),
		sources: sources.map((source) => ({ doi: textOf(source.doi)?.toLowerCase(), url: textOf(source.url), version: textOf(source.version) ?? textOf(source.revision) }))
	};
}

function checkDataset(dataset, lookup, manifests, report) {
	const manifest = manifests.get(dataset.manifest);
	if (typeof manifest !== 'object' || manifest === null) return report('dataset-manifest', 'manifest', `${dataset.manifest} does not exist or is not JSON`);
	const facts = manifestFacts(manifest);
	const stated = new Set(facts.licences.map(licenceKey));
	const claimed = new Set(dataset.licences.map(licenceKey));
	if (claimed.size !== stated.size || ![...claimed].every((name) => stated.has(name))) report('dataset-manifest', 'licences', `the manifest states ${facts.licences.join(', ') || 'no licence'} for its files`);

	// The version is that of the source the pack was made from, so it has to be a
	// source that both the entry and the manifest name.
	const named = dataset.described_in
		.map(lookup)
		.filter((source) => source?.type === 'Source')
		.map((source) => ({ source, stated: facts.sources.filter((from) => (from.doi && from.doi === source.doi) || (from.url && from.url === source.url)) }))
		.filter((match) => match.stated.length > 0);
	if (named.length === 0) return report('dataset-manifest', 'described_in', 'none of its sources has a DOI or an address the manifest names');
	const data = named.filter((match) => match.source.kind === 'dataset');
	const versions = facts.version ? [facts.version] : [...new Set((data.length > 0 ? data : named).flatMap((match) => match.stated.map((from) => from.version)).filter(Boolean))].sort(compareText);
	if (!versions.includes(dataset.version)) report('dataset-manifest', 'version', `the manifest states ${versions.join(', ') || 'no version'}`);
	return undefined;
}

// In the repository the owner reviews every claim and sees when one touches an
// assessed value. In a browser nobody does, so the rules are stricter: a claim
// comes from the paper that was read, and nothing local replaces what the
// shared graph has from an assessment report, whatever the import calls itself.
function checkLocal(entry, lookup, source, shared, report) {
	const replaces = { Claim: 'updates', Source: 'supersedes' }[entry.type];
	for (const id of asList(entry[replaces])) {
		const target = lookup(id);
		const guarded = target?.type === 'Claim' ? isProtectedClaim(target, lookup) : target?.kind === 'assessment-report';
		if (shared.has(id) && guarded) report('assessed-protected', replaces, `${id} is part of the shared graph's assessed knowledge, which a local import cannot replace`);
	}
	if (entry.type !== 'Claim') return;
	entry.supported_by.forEach((support, i) => {
		if (support.source !== source) report('import-source', `supported_by[${i}].source`, `is ${support.source}, but the text that was read is that of ${source}`);
	});
}
