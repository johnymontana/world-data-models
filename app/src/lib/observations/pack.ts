// The observations pack as the page uses it: the manifest's entries with their
// series. Built by pipeline/observations; every file is checked against its
// checksum by VerifiedPack before it is parsed.

import { VerifiedPack } from '../packs/verified';

export interface Licence {
	/** An SPDX identifier or a marker from docs/features/data-licences.md. */
	spdx: string;
	name: string;
	url: string;
	/** What the publisher's page said when it was read. */
	found: string;
	foundAt: string;
	checked: string;
}

/** One file of the pack, as its manifest describes it. */
export interface DatasetInfo {
	id: string;
	indicator: string;
	title: string;
	publisher: string;
	homepage: string;
	path: string;
	version: string;
	retrieved: string;
	unit: string;
	/** What the published values are relative to. */
	baseline: string;
	uncertainty: string;
	source: { url: string; sha256: string }[];
	licence: Licence;
	citation: string;
	transformation: string;
	note: string;
	check: { state: 'current' | 'stale'; date: string; error?: string };
}

export interface ObservationsManifest {
	files: DatasetInfo[];
	/** Datasets that have never been retrieved. */
	missing: { id: string; title: string; error: string }[];
	/** Datasets left out on purpose, with the reason. */
	excluded: { name: string; reason: string; url: string }[];
}

export interface Observation {
	year: number;
	value: number;
	lower: number | null;
	upper: number | null;
	/** False if the year (for sea ice, the month) was still running when the file was retrieved. */
	complete: boolean;
	/** Months of the year that the value covers: 1 for a month’s mean. Null if the publisher does not say. */
	months: number | null;
}

export interface Dataset {
	info: DatasetInfo;
	rows: Observation[];
}

/** An assessed period mean, such as human-induced warming. */
export interface Assessed {
	from: number;
	to: number;
	value: number;
	lower: number;
	upper: number;
	definition: string;
}

export interface Observations {
	manifest: ObservationsManifest;
	datasets: Dataset[];
	humanInduced: { info: DatasetInfo; rows: Assessed[] } | null;
}

/** Split CSV text into records. Quoted cells may hold commas and doubled quotes, but no line breaks. */
export function parseCsv(text: string): Record<string, string>[] {
	const split = (line: string) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2] ?? '');
	const [head, ...lines] = text.split(/\r?\n/).filter((line) => line !== '');
	if (!head) throw new Error('an empty CSV file');
	const columns = split(head);
	return lines.map((line) => {
		const cells = split(line);
		if (cells.length !== columns.length) throw new Error(`a CSV row has ${cells.length} cells for ${columns.length} columns: ${line}`);
		return Object.fromEntries(columns.map((c, i) => [c, cells[i]!]));
	});
}

function number(text: string | undefined, what: string): number {
	const value = text ? Number(text) : NaN;
	if (!Number.isFinite(value)) throw new Error(`${what} is not a number: "${text ?? ''}"`);
	return value;
}

const optional = (text: string | undefined, what: string) => (text ? number(text, what) : null);

export function parseObservations(text: string): Observation[] {
	return parseCsv(text).map((r) => {
		if (r.status !== 'complete' && r.status !== 'partial') throw new Error(`unknown status "${r.status ?? ''}"`);
		return {
			year: number(r.year, 'year'),
			value: number(r.value, 'value'),
			lower: optional(r.lower, 'lower'),
			upper: optional(r.upper, 'upper'),
			complete: r.status === 'complete',
			months: optional(r.months, 'months')
		};
	});
}

const HUMAN_INDUCED = 'human-induced-warming';

export async function loadObservations(manifestUrl: string): Promise<Observations> {
	const pack = await VerifiedPack.open<ObservationsManifest>(manifestUrl);
	const texts = await Promise.all(pack.manifest.files.map(async (info) => ({ info, text: await pack.text(info.path) })));
	const assessed = texts.find((f) => f.info.indicator === HUMAN_INDUCED);
	return {
		manifest: pack.manifest,
		datasets: texts.filter((f) => f !== assessed).map(({ info, text }) => ({ info, rows: parseObservations(text) })),
		humanInduced: assessed
			? {
					info: assessed.info,
					rows: parseCsv(assessed.text).map((r) => ({
						from: number(r.from, 'from'),
						to: number(r.to, 'to'),
						value: number(r.value, 'value'),
						lower: number(r.lower, 'lower'),
						upper: number(r.upper, 'upper'),
						definition: r.definition ?? ''
					}))
				}
			: null
	};
}
