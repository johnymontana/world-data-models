import type { IntakeResult } from '../../../../intake/core/index.mjs';
import { libraryLabel, provenanceProblems, type Entry, type Provenance } from '../../../../knowledge/core/index.mjs';
import type { EachEntry } from '../library';

/** The shared label already spells out peer review except for these source kinds. */
export function reviewedLabel(entry: Entry, entries: Entry[]): string {
	const lookup = (id: string) => entries.find((e) => e.id === id);
	const label = libraryLabel(entry, lookup);
	const source = entry.type === 'Claim' ? lookup(entry.supported_by[0]!.source) : entry;
	return source?.type === 'Source' && ['assessment-report', 'dataset', 'software'].includes(source.kind)
		? `${label} · Peer reviewed · ${source.peer_reviewed}` : label;
}

/** Keep entries unchanged, including their quantities and evidence. Only claims are optional. */
export function selection(result: IntakeResult, selected: string[]) {
	if (result.status !== 'entries' || !result.entries || !result.provenance || provenanceProblems(result.provenance).length) {
		throw new Error('There is no complete import to keep.');
	}
	const provenance = result.provenance as Provenance;
	const entries = result.entries.filter((entry) => entry.type !== 'Claim' || selected.includes(entry.id));
	const each: EachEntry = {};
	for (const entry of entries) {
		const claim = result.claims?.find((row) => row.id === entry.id);
		if (entry.type === 'Claim' && !claim) throw new Error('Missing claim review.');
		each[entry.id] = { user_confirmed: true, check_result: claim?.check_result ?? provenance.check_result };
	}
	return { entries, provenance, each };
}

export interface Compare {
	before: Entry[];
	entries: Entry[];
}
