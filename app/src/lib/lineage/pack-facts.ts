// What a pack's manifest says about where its files come from, in one shape for
// the panel. The manifests have three (see ../packs/verified.ts).

import type { LicenceEntry } from '../packs/licence';

export interface SourceFact {
	/** Empty if the manifest gives none. */
	name: string;
	version: string;
	doi: string;
	/** What was read from it, such as `tas`; empty if the manifest does not say. */
	variable: string;
	url: string;
	/** The manifest's own entry, for `LicenceLabel`; null if it states no licence for this source. */
	licence: LicenceEntry | null;
	attribution: string;
}

export interface FileFact {
	path: string;
	sha256: string;
	title: string;
	version: string;
	/** The scenario the file belongs to; empty if it serves all. */
	scenario: string;
	sources: SourceFact[];
	licence: LicenceEntry | null;
	attribution: string;
	/** Keys into `PackFacts.upstreams`. */
	upstream: string[];
}

export interface PackFacts {
	name: string;
	title: string;
	version: string;
	attribution: string;
	description: string;
	/** Of the manifest, which pins every file. */
	sha256: string;
	url: string;
	/** For the whole pack, if the manifest states one. */
	licence: LicenceEntry | null;
	files: FileFact[];
	/** Sources of the pack as a whole. */
	sources: SourceFact[];
	/** What the files' sources were themselves made from. */
	upstreams: Map<string, SourceFact>;
}

/** Which part of a pack a number rests on. Anything left out means all of it. */
export interface PackPart {
	/** Paths of files. */
	files?: string[] | undefined;
	/** Leave out the files of every other scenario. */
	scenario?: string | undefined;
	/** DOIs of the pack's sources, for a pack that says where it comes from as a whole. */
	dois?: string[] | undefined;
	/** Leave out sources of every other variable: two can share a DOI. */
	variables?: string[] | undefined;
}

type Raw = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): Raw[] => (Array.isArray(value) ? (value as Raw[]) : value && typeof value === 'object' ? [value as Raw] : []);
const licenceOf = (entry: Raw): LicenceEntry | null => (entry.licence ? (entry as unknown as LicenceEntry) : null);

const source = (s: Raw): SourceFact => ({
	name: text(s.model) && text(s.experiment) ? [s.model, s.experiment, s.variable].map(text).filter(Boolean).join(', ') : text(s.name) || text(s.title),
	version: text(s.version) || text(s.revision),
	doi: text(s.doi),
	variable: text(s.variable),
	url: text(s.url) || text(s.homepage),
	licence: licenceOf(s),
	attribution: text(s.attribution) || text(s.citation)
});

/** `source` names one or several, `sources` gives more about them by name: one entry for each address. */
function sourcesOf(file: Raw): SourceFact[] {
	const byAddress = new Map<string, Raw>();
	for (const s of [...list(file.source), ...list(Object.values((file.sources as object | undefined) ?? {}))]) {
		const address = text(s.url) || text(s.doi);
		byAddress.set(address, { ...byAddress.get(address), ...s });
	}
	return [...byAddress.values()].map(source);
}

export function packFacts(manifest: unknown, { url, sha256 }: { url: string; sha256: string }): PackFacts {
	const m = manifest as Raw;
	return {
		name: text(m.pack) || text(m.name),
		title: text(m.title) || text(m.pack) || text(m.name),
		version: text(m.version) || text(m.built),
		attribution: text(m.attribution),
		description: text(m.description),
		sha256,
		url,
		licence: licenceOf(m),
		files: list(m.files ?? m.parts).map((f) => ({
			path: text(f.path) || text(f.file),
			sha256: text(f.sha256),
			title: text(f.title),
			version: text(f.version),
			scenario: text(f.scenario),
			sources: sourcesOf(f),
			licence: licenceOf(f),
			attribution: text(f.attribution) || text(f.citation),
			upstream: list(f.upstream).map((u) => text(u.ref))
		})),
		sources: list(m.sources).map(source),
		upstreams: new Map(Object.entries((m.upstreams as Record<string, Raw> | undefined) ?? {}).map(([key, s]) => [key, source(s)]))
	};
}

/** The files and sources that matter to one number. Throws if a file is asked for that the pack does not have. */
export function narrow(facts: PackFacts, { files, scenario, dois, variables }: PackPart): PackFacts {
	const missing = files?.find((path) => !facts.files.some((f) => f.path === path));
	if (missing) throw new Error(`${missing} is not in the pack ${facts.name}`);
	return {
		...facts,
		files: facts.files.filter((f) => (!files || files.includes(f.path)) && (!scenario || !f.scenario || f.scenario === scenario)),
		sources: facts.sources.filter((s) => (!dois || dois.includes(s.doi)) && (!variables || !s.variable || variables.includes(s.variable)))
	};
}

/** Keys of what the shown files were made from in turn, each once. */
export const upstreamKeys = (facts: PackFacts): string[] => [...new Set(facts.files.flatMap((f) => f.upstream))].filter((key) => facts.upstreams.has(key));

export const upstreamsOf = (facts: PackFacts): SourceFact[] => upstreamKeys(facts).map((key) => facts.upstreams.get(key)!);
