// One run as a file that can be read without this app: the record itself, and
// where its model and its data come from.

import type { SourceFact } from './pack-facts';
import type { Trace } from './trace';

const source = ({ name, version, doi, url, licence, attribution }: SourceFact) => ({ name, version, doi, url, licence: licence?.licence ?? null, attribution });

export function exportRun({ run, model, packs }: Trace): string {
	const { id, recordedAt, inputsHash, scenario, inputs, summary, pin } = run;
	return `${JSON.stringify(
		{
			format: 1,
			kind: 'world-data-models/run',
			run: { id, recordedAt, inputsHash, model: run.model, scenario, inputs, packs: run.packs, summary, pin },
			about: {
				model: model.entry && { name: model.entry.name, sources: model.entry.sources },
				packs: packs.map(({ name, sha256, facts, changed }) => ({
					name,
					/** The run's own; if `changed`, the rest describes a later manifest. */
					sha256,
					changed,
					files: facts?.files.map((f) => ({ path: f.path, sha256: f.sha256, title: f.title, licence: f.licence?.licence ?? null, attribution: f.attribution, sources: f.sources.map(source) })) ?? null,
					sources: facts?.sources.map(source) ?? null
				}))
			}
		},
		null,
		'\t'
	)}\n`;
}
