// One run as a file that can be read without this app: the record itself, and
// where its model and its data come from.

import { licenceLabel, type LicenceEntry } from '../packs/licence';
import { upstreamKeys, type SourceFact } from './pack-facts';
import type { Trace } from './trace';

/**
 * The licence with the two fields that can restrict it further, spelled as in
 * the manifest, and the words that a page shows for all three. Null where the
 * manifest states none.
 */
const terms = (entry: LicenceEntry | null) =>
	entry ? { licence: entry.licence, licence_status: entry.licence_status, service_terms: entry.service_terms, licence_label: licenceLabel(entry) } : { licence: null };

const source = ({ name, version, doi, url, licence, attribution }: SourceFact) => ({ name, version, doi, url, ...terms(licence), attribution });

export function exportRun({ run, model, packs }: Trace): string {
	const { id, recordedAt, inputsHash, scenario, inputs, summary, pin } = run;
	return `${JSON.stringify(
		{
			format: 1,
			kind: 'world-data-models/run',
			run: { id, recordedAt, inputsHash, model: run.model, scenario, inputs, packs: run.packs, summary, pin },
			about: {
				model: model.entry && { name: model.entry.name, sources: model.entry.sources },
				/** How what ran differs from the model above, if it does. */
				differs: model.differs,
				packs: packs.map(({ name, sha256, facts, changed }) => ({
					name,
					/** The run's own; if `changed`, the rest describes a later manifest. */
					sha256,
					changed,
					title: facts?.title,
					version: facts?.version,
					attribution: facts?.attribution,
					...terms(facts?.licence ?? null),
					files: facts?.files.map((f) => ({ path: f.path, sha256: f.sha256, title: f.title, ...terms(f.licence), attribution: f.attribution, sources: f.sources.map(source), upstream: f.upstream })) ?? null,
					sources: facts?.sources.map(source) ?? null,
					/** What the files' sources were made from, by the keys in `upstream`. */
					upstreams: facts && Object.fromEntries(upstreamKeys(facts).map((key) => [key, source(facts.upstreams.get(key)!)]))
				}))
			}
		},
		null,
		'\t'
	)}\n`;
}
