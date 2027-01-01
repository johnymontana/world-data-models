// What a set of changes does to the graph: what is new, what it touches, and
// which displayed values move. Shown to the owner on an intake pull request and
// to a user before a local import is kept.

import { canonicalEntry } from './entries.mjs';
import { linksOf } from './schema.mjs';
import { basisLabel, byId, entryTitle, evidenceLabel, locatorText, quantityInContext, sourceLabel } from './labels.mjs';
import { shownStatus, updatedClaims } from './graph.mjs';
import { compareText } from './text.mjs';

const REACHED_TYPES = ['Concept', 'Variable', 'Model', 'Scenario', 'OpenQuestion', 'Experiment'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function summary(entry) {
	const out = { id: entry.id, type: entry.type, title: entryTitle(entry) };
	if (entry.type === 'Source') out.label = sourceLabel(entry);
	if (entry.type === 'Claim') out.label = basisLabel(entry);
	if (entry.placeholder) out.label = 'Placeholder';
	return out;
}

/** Ids within `depth` links of an id, in either direction, without the id itself. */
export function within(id, neighbours, depth) {
	const seen = new Set([id]);
	let edge = [id];
	for (let i = 0; i < depth; i++) {
		edge = [...new Set(edge.flatMap((at) => [...(neighbours.get(at) ?? [])]))].filter((next) => !seen.has(next));
		for (const next of edge) seen.add(next);
	}
	seen.delete(id);
	return [...seen].sort(compareText);
}

// Who is linked to whom, leaving sources out: two claims from one report have
// the report in common and nothing else, and a path through it would connect
// everything an assessment says with everything else it says.
function neighbourMap(entries) {
	const sources = new Set(entries.filter((entry) => entry.type === 'Source').map((entry) => entry.id));
	const map = new Map(entries.map((entry) => [entry.id, new Set()]));
	for (const entry of entries) {
		if (sources.has(entry.id)) continue;
		for (const link of linksOf(entry)) {
			if (sources.has(link.id)) continue;
			map.get(entry.id).add(link.id);
			map.get(link.id)?.add(entry.id);
		}
	}
	return map;
}

/**
 * Compare two sets of valid entries.
 *
 * @returns {added, changed, removed, claims, quantities}
 *   added, removed  [{id, type, title, label?}]
 *   changed         the same, with `fields`: the fields that differ
 *   claims          one item per new or changed claim: what it says, its
 *                   sources, what it reaches within two links (not counting
 *                   paths through a shared source), and which claims it
 *                   updates, contrasts with or supports
 *   quantities      every claim that existed before and whose shown value
 *                   changes: {id, reason, by, before, after}. The baseline,
 *                   period and conditions are part of the shown value: the same
 *                   number for other years says something else. `reason` is
 *                   edited, superseded (`by` names the newer claim and `after`
 *                   is its value) or removed
 */
export function compareEntries(before, after) {
	const old = new Map(before.map((entry) => [entry.id, entry]));
	const now = new Map(after.map((entry) => [entry.id, entry]));
	const added = byId(after.filter((entry) => !old.has(entry.id)));
	const removed = byId(before.filter((entry) => !now.has(entry.id)));
	const changed = byId(after.filter((entry) => old.has(entry.id) && !same(canonicalEntry(entry), canonicalEntry(old.get(entry.id)))));
	const fieldsChanged = (entry) => {
		const previous = old.get(entry.id);
		return [...new Set([...Object.keys(previous), ...Object.keys(entry)])].filter((name) => !same(canonicalEntry(previous)[name], canonicalEntry(entry)[name])).sort(compareText);
	};

	const neighbours = neighbourMap(after);
	const updatedBefore = updatedClaims(before);
	const updatedNow = updatedClaims(after);
	const claims = [...added, ...changed]
		.filter((entry) => entry.type === 'Claim')
		.map((claim) => {
			const reached = within(claim.id, neighbours, 2).map((id) => now.get(id)).filter((entry) => entry && REACHED_TYPES.includes(entry.type));
			return {
				...summary(claim),
				change: old.has(claim.id) ? 'changed' : 'added',
				value: quantityInContext(claim.quantity),
				status: shownStatus(claim, updatedNow),
				evidence: evidenceLabel(claim),
				verification: claim.verification,
				sources: claim.supported_by.map((support) => ({ ...(now.has(support.source) ? summary(now.get(support.source)) : { id: support.source }), locator: locatorText(support.locator) })),
				reaches: Object.fromEntries(REACHED_TYPES.map((type) => [type, reached.filter((entry) => entry.type === type).map(summary)]).filter(([, list]) => list.length > 0)),
				updates: (claim.updates ?? []).map((id) => claimSummary(now.get(id))),
				contrasts_with: (claim.contrasts_with ?? []).map((id) => claimSummary(now.get(id))),
				supports: (claim.supports ?? []).map((id) => claimSummary(now.get(id)))
			};
		});

	const quantities = [];
	for (const claim of byId(before.filter((entry) => entry.type === 'Claim'))) {
		const current = now.get(claim.id);
		const was = quantityInContext(claim.quantity);
		const row = { id: claim.id, title: entryTitle(claim), basis: claim.basis, before: was };
		if (!current || current.type !== 'Claim') {
			if (was) quantities.push({ ...row, reason: 'removed', by: [], after: '' });
			continue;
		}
		const is = quantityInContext(current.quantity);
		if (is !== was) quantities.push({ ...row, reason: 'edited', by: [], after: is });
		const newer = (updatedNow.get(claim.id) ?? []).filter((id) => !(updatedBefore.get(claim.id) ?? []).includes(id));
		if (newer.length > 0 && (is || newer.some((id) => now.get(id).quantity))) {
			quantities.push({ ...row, before: is, reason: 'superseded', by: newer, after: newer.map((id) => quantityInContext(now.get(id).quantity)).filter(Boolean).join(' / ') });
		}
	}
	return { added: added.map(summary), changed: changed.map((entry) => ({ ...summary(entry), fields: fieldsChanged(entry) })), removed: removed.map(summary), claims, quantities };
}

const claimSummary = (claim) => ({ ...summary(claim), value: quantityInContext(claim.quantity) });

/**
 * Text as literal Markdown. Entries can come from strangers' documents, so
 * nothing in one may become a link, a mention, a reference or a table cell.
 */
export function escapeMarkdown(text) {
	return String(text)
		.replace(/[\\`*_{}[\]()<>#+!|~$&-]/g, (character) => (character === '<' ? '&lt;' : character === '>' ? '&gt;' : character === '&' ? '&amp;' : `\\${character}`))
		.replace(/@/g, '@<!-- -->')
		// GitHub makes a link of a bare address, and an issue of its own pages a reference.
		.replace(/:(?=\/\/)/g, ':<!-- -->')
		.replace(/\b(GH|www)(?=[-\\.])/gi, '$1<!-- -->');
}

/** How many changed files a report names. */
const MAX_FILES = 50;
const md = escapeMarkdown;
const line = (item) => `\`${item.id}\` ${md(item.title ?? '')}${item.label ? ` (${md(item.label)})` : ''}`;

/** The comparison as Markdown. `change` is what `classifyChange` returned, if there is one. */
export function impactMarkdown(impact, { title = 'Knowledge graph: what this changes', change } = {}) {
	const out = [`## ${title}`, ''];
	const count = (list, what) => `${list.length} ${what}`;
	out.push(`${count(impact.added, 'added')}, ${count(impact.changed, 'changed')}, ${count(impact.removed, 'removed')}; ${impact.quantities.length} displayed ${impact.quantities.length === 1 ? 'value changes' : 'values change'}.`, '');
	if (change) {
		const words = {
			none: 'no entry changes.',
			// Only a caller that compared every file (format_files, other_files) may say so.
			additive: change.other_files ? 'additive. Only new entries; no existing file is touched.' : 'additive: only new entries. Files other than entries were not compared.',
			editing: 'changes more than a new entry would.',
			protected: '**touches assessed claims or their sources.** Check this against the assessment report itself.'
		};
		out.push(`Kind of change: ${words[change.class]}`, '');
		const files = [
			...[...change.changed, ...change.removed].map((path) => ['Existing entry', path]),
			...(change.format_files ?? []).map((path) => ['File of the format or its tools', path]),
			...(change.other_files ?? []).map((path) => ['Other file', path])
		];
		if (files.length > 0) {
			const shown = files.slice(0, MAX_FILES).map(([what, path]) => `- ${what}: ${md(path.replace(/[^\x20-\x7e]/g, '?'))}`);
			if (files.length > MAX_FILES) shown.push(`- and ${files.length - MAX_FILES} more`);
			out.push(...shown, '');
		}
		if (change.reasons.length > 0) out.push(...change.reasons.map((reason) => `- ${md(reason)}`), '');
	}
	out.push('### Displayed values that change', '');
	if (impact.quantities.length === 0) out.push('None.', '');
	else {
		out.push('| Claim | Before | After | Why |', '| --- | --- | --- | --- |');
		for (const row of impact.quantities) {
			const why = row.reason === 'superseded' ? `superseded by ${row.by.map((id) => `\`${id}\``).join(', ')}` : row.reason;
			out.push(`| \`${row.id}\`${row.basis === 'assessed' ? ' (assessed)' : ''} | ${md(row.before) || 'no value'} | ${md(row.after) || 'no value'} | ${why} |`);
		}
		out.push('');
	}
	if (impact.claims.length > 0) out.push('### New and changed claims', '');
	for (const claim of impact.claims) {
		out.push(`#### \`${claim.id}\` (${claim.change})`, '', md(claim.title), '');
		out.push(`- ${md(claim.label)}. ${claim.evidence}. ${claim.verification === 'checked' ? 'Checked against the source.' : '**Not yet checked against the source.**'} Status: ${claim.status}.`);
		if (claim.value) out.push(`- Value: ${md(claim.value)}`);
		for (const source of claim.sources) out.push(`- Source: ${line(source)}, ${md(source.locator)}`);
		for (const [field, words] of [['updates', 'Updates'], ['contrasts_with', 'Contrasts with'], ['supports', 'Supports']]) {
			for (const other of claim[field]) out.push(`- ${words}: ${line(other)}${other.value ? `: ${md(other.value)}` : ''}`);
		}
		for (const [type, list] of Object.entries(claim.reaches)) out.push(`- Within two links, ${type}: ${list.map((item) => `\`${item.id}\``).join(', ')}`);
		out.push('');
	}
	for (const [list, heading] of [[impact.added, 'Added'], [impact.changed, 'Changed'], [impact.removed, 'Removed']]) {
		if (list.length === 0) continue;
		out.push(`### ${heading}`, '');
		for (const item of list) out.push(`- ${item.type}: ${line(item)}${item.fields ? `. Fields: ${item.fields.map((name) => `\`${name}\``).join(', ')}` : ''}`);
		out.push('');
	}
	return out.join('\n').trimEnd() + '\n';
}
