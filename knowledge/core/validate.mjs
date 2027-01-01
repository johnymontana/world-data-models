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
	'assessed-basis': 'Only what an assessment report states may be called assessed',
	'assessed-protected': 'Only an assessment report may update, supersede or contest an assessed claim or an assessment report',
	'dataset-manifest': 'A dataset points to a pack manifest in this repository that states the same version, licences and DOI'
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
	return claim.supported_by.every((support) => lookup(support.source)?.kind === 'assessment-report');
}

/**
 * Check entries against every rule.
 *
 * @param items    [{entry, path?, text?}] or what `readFiles` returns. The file
 *                 name and the canonical form are checked when path and text are there.
 * @param options  reference: entries that already exist and are not reported on
 *                   (the shared graph, when a browser checks a local import);
 *                 retired: parsed contents of knowledge/retired/, as items;
 *                 manifests: Map from manifest path to parsed JSON, or null if
 *                   it does not exist. Leave out to skip that one rule.
 * @returns        [{rule, id, path, field, message}], in a stable order. Empty means valid.
 */
export function validateEntries(items, { reference = [], retired = [], manifests } = {}) {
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
		else retiredIds.set(item.entry.id, item.entry);
	}
	const index = new Map(reference.map((entry) => [entry.id, entry]));
	const dois = new Map(reference.filter((entry) => entry.type === 'Source' && entry.doi).map((entry) => [entry.doi, entry.id]));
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
	const all = [...index.values()];
	for (const item of sound) {
		const { entry } = item;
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
		if (entry.type === 'Dataset' && manifests) checkDataset(entry, lookup, manifests, (rule, field, message) => add(rule, item, field, message));
		const described = Object.entries(TYPES[entry.type].fields).filter(([name, spec]) => spec.describes && entry[name] !== undefined);
		if (described.length > 0 && !entry.described_in && !entry.placeholder) {
			add('unsourced', item, described[0][0], 'needs `described_in`, or `placeholder: true` until a source is found');
		}
	}
	return problems.sort((a, b) => compareText(a.path, b.path) || compareText(a.id, b.id) || compareText(a.field, b.field) || compareText(a.rule, b.rule) || compareText(a.message, b.message));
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
		if (lookup(id)?.basis === 'assessed' && !(claim.basis === 'assessed' && backed)) {
			report('assessed-protected', 'updates', `${id} is an assessed value; record this beside it with \`supports\` or \`contrasts_with\``);
		}
	}
	const linked = (field) => all.filter((other) => other.type === 'Claim' && asList(other[field]).includes(claim.id));
	if (claim.status === 'superseded' && linked('updates').length === 0) report('status', 'status', 'is superseded, but no claim updates it');
	if (claim.basis === 'assessed' && claim.status === 'contested' && !linked('contrasts_with').some((other) => other.basis === 'assessed' && isAssessmentBacked(other, lookup))) {
		report('assessed-protected', 'status', 'only a claim from an assessment report can make an assessed claim contested; other evidence is linked with `contrasts_with`');
	}
}

/** Licence names compared without regard to spaces, hyphens or case: "CC BY 4.0" is "CC-BY-4.0". */
const licenceKey = (name) => name.toLowerCase().replace(/[\s-]+/g, '-');

/** Every version, licence and DOI a pack manifest states, at any depth. */
export function manifestFacts(manifest) {
	const facts = { versions: new Set(), licences: new Set(), dois: new Set() };
	const walk = (value) => {
		if (Array.isArray(value)) return value.forEach(walk);
		if (typeof value !== 'object' || value === null) return undefined;
		for (const name of ['version', 'revision']) if (typeof value[name] === 'string') facts.versions.add(value[name]);
		if (typeof value.doi === 'string') facts.dois.add(value.doi.toLowerCase());
		const licence = value.licence?.spdx ?? value.licence;
		if (typeof licence === 'string') facts.licences.add(licence);
		return Object.values(value).forEach(walk);
	};
	walk(manifest);
	return { versions: [...facts.versions].sort(compareText), licences: [...facts.licences].sort(compareText), dois: [...facts.dois].sort(compareText) };
}

function checkDataset(dataset, lookup, manifests, report) {
	const manifest = manifests.get(dataset.manifest);
	if (!manifest) return report('dataset-manifest', 'manifest', `${dataset.manifest} does not exist or is not JSON`);
	const facts = manifestFacts(manifest);
	if (!facts.versions.includes(dataset.version)) report('dataset-manifest', 'version', `the manifest states ${facts.versions.join(', ') || 'no version'}`);
	const stated = facts.licences.map(licenceKey).sort(compareText).join('|');
	if (dataset.licences.map(licenceKey).sort(compareText).join('|') !== stated) report('dataset-manifest', 'licences', `the manifest states ${facts.licences.join(', ') || 'no licence'}`);
	const dois = dataset.described_in.map((id) => lookup(id)?.doi).filter(Boolean);
	if (facts.dois.length > 0 && !dois.some((doi) => facts.dois.includes(doi))) report('dataset-manifest', 'described_in', `none of its sources has a DOI the manifest names (${facts.dois.join(', ')})`);
	return undefined;
}

