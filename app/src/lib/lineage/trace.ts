// From a recorded run to everything it rests on: a pure function over the run
// from `workspace`, the matching entries from `knowledge`, and what the packs'
// manifests say. The stores share keys and nothing else. ./load.ts does the
// reading.

import type { Params, QueryResult } from '../runtime';
import type { RecordedRun } from '../session/run-registry';
import { inputLines, type InputLine } from './inputs';
import { differenceOf, type Difference } from './models';
import { narrow, type PackFacts } from './pack-facts';

/** A `Model`, `Scenario` or `Dataset` of the knowledge graph. */
export interface Entry {
	key: string;
	name: string;
	/** What it is, in a few sentences. */
	text: string;
	sources: { title: string; doi: string | null; url: string | null }[];
}

export interface Entries {
	model: Entry | null;
	scenario: Entry | null;
	/** With the path of the pack's manifest in the repository. */
	datasets: (Entry & { manifest: string })[];
}

export interface TracedPack {
	name: string;
	/** The manifest's checksum when the run was made. */
	sha256: string;
	/** What the manifest says, of the files this run read; null if it could not be read. */
	facts: PackFacts | null;
	problem: string;
	/** The manifest on this site is another one than the run read: `facts` are today's. */
	changed: boolean;
	dataset: Entry | null;
}

export interface Trace {
	run: RecordedRun;
	inputs: InputLine[];
	model: {
		entry: Entry | null;
		/** How the module that ran differs from the published model that `entry` describes; null if it is that model. */
		differs: Difference | null;
		/** Whether this build of the app has the very module that ran. */
		current: boolean;
	};
	scenario: { id: string; label: string; entry: Entry | null } | null;
	packs: TracedPack[];
	/** Why the knowledge graph could not be read, or empty. */
	problem: string;
}

export const NO_ENTRIES: Entries = { model: null, scenario: null, datasets: [] };

/** The two places a manifest can be in the repository. */
const manifestPaths = (pack: string) => [`packs/${pack}/manifest.json`, `app/static/packs/${pack}/manifest.json`];

const SOURCES = '[(n)-[:DESCRIBED_IN]->(s:Source) | {title: s.title, doi: s.doi, url: s.url}] AS sources';

/** The entries a run's keys lead to. `query` reads the `knowledge` store. */
export async function readEntries(run: RecordedRun, query: (cypher: string, params: Params) => Promise<QueryResult>): Promise<Entries> {
	const one = async (cypher: string, key: string | undefined): Promise<Entry | null> => (key ? (((await query(cypher, { key })).rows[0] as unknown as Entry) ?? null) : null);
	const [model, scenario, datasets] = await Promise.all([
		one(`MATCH (n:Model {key: $key}) RETURN n.key AS key, n.name AS name, n.summary AS text, ${SOURCES}`, run.model.name),
		one(`MATCH (n:Scenario {key: $key}) RETURN n.key AS key, n.name AS name, n.framing AS text, ${SOURCES}`, run.scenario?.id),
		query(`MATCH (n:Dataset) WHERE n.manifest IN $manifests RETURN n.key AS key, n.name AS name, n.summary AS text, n.manifest AS manifest, ${SOURCES}`, {
			manifests: run.packs.flatMap((p) => manifestPaths(p.name))
		})
	]);
	return { model, scenario, datasets: datasets.rows as unknown as Entries['datasets'] };
}

/**
 * `packs` holds, by name, what each manifest says now or why it could not be
 * read. `build` is the module of the run's crate in this build, if there is one.
 */
export function traceRun(run: RecordedRun, entries: Entries, packs: ReadonlyMap<string, PackFacts | Error>, build: { sha256: string } | null, problem = ''): Trace {
	return {
		run,
		inputs: inputLines(run),
		model: { entry: entries.model, differs: differenceOf(run.model.name), current: build?.sha256 === run.model.sha256 },
		scenario: run.scenario && { ...run.scenario, entry: entries.scenario },
		packs: run.packs.map(({ name, sha256, files }) => {
			const found = packs.get(name) ?? new Error('not looked for');
			// A later version of the pack may lack a file that the run read.
			const facts = found instanceof Error ? null : narrow(found, { scenario: run.scenario?.id, files: files?.filter((path) => found.files.some((f) => f.path === path)) });
			return {
				name,
				sha256,
				facts,
				problem: found instanceof Error ? found.message : '',
				changed: facts !== null && facts.sha256 !== sha256,
				dataset: entries.datasets.find((d) => manifestPaths(name).includes(d.manifest)) ?? null
			};
		}),
		problem
	};
}
