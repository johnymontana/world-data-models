// The warming AR6 assessed, from packs/ar6-warming. See that pack's README
// for which figure each number comes from.

import { VerifiedPack } from '../packs/verified';

export interface AssessedRange {
	from: number;
	to: number;
	best: number;
	/** The very likely (5–95%) range; for an annual mean, the mean of each year's. */
	low: number;
	high: number;
	/**
	 * `assessed`: what AR6 states for the period. `annual-mean`: averaged here
	 * from AR6's annual data, which is not what it assessed for the period; the
	 * range comes out narrower. Label it wherever it is shown.
	 */
	basis: 'assessed' | 'annual-mean';
}

/** Long term first, then near and mid term, by scenario id. */
export type Assessment = ReadonlyMap<string, AssessedRange[]>;

interface Manifest {
	files: { path: string; scenario?: string }[];
}

const rows = (csv: string): string[][] =>
	csv
		.trim()
		.split(/\r?\n/)
		.map((line) => line.split(','));

/** The `total` rows of Figure SPM.4b: the long-term column of Table SPM.1. */
export function parseLongTerm(csv: string): Map<string, AssessedRange> {
	const [header, ...body] = rows(csv);
	const at = (name: string) => {
		const i = header!.indexOf(name);
		if (i < 0) throw new Error(`the AR6 file has no column ${name}`);
		return i;
	};
	const [scenario, forcing, p50, p05, p95] = ['scenario', 'forcing', 'p50', 'p05', 'p95'].map(at) as [number, number, number, number, number];
	return new Map(
		body
			.filter((r) => r[forcing] === 'total')
			.map((r) => [r[scenario]!, { from: 2081, to: 2100, best: Number(r[p50]), low: Number(r[p05]), high: Number(r[p95]), basis: 'assessed' }])
	);
}

/** Mean of an annual series of Figure SPM.8a over calendar years: not AR6's own value for the period. */
export function averageAnnual(csv: string, from: number, to: number): AssessedRange {
	const [header, ...body] = rows(csv);
	if (header!.join() !== 'Year,5%,Mean,95%') throw new Error(`unexpected columns in the AR6 file: ${header!.join()}`);
	const within = body.map((r) => r.map(Number)).filter((r) => r[0]! >= from && r[0]! <= to);
	if (within.length !== to - from + 1) throw new Error(`the AR6 file does not cover ${from}–${to}`);
	const mean = (column: number) => within.reduce((sum, r) => sum + r[column]!, 0) / within.length;
	return { from, to, best: mean(2), low: mean(1), high: mean(3), basis: 'annual-mean' };
}

export async function loadAssessment(manifestUrl: string | URL): Promise<Assessment> {
	const pack = await VerifiedPack.open<Manifest>(manifestUrl);
	const longTerm = parseLongTerm(await pack.text('ts_warming_ranges_1850-1900_base_panel_b.csv'));
	const annual = pack.manifest.files.filter((f): f is { path: string; scenario: string } => f.scenario !== undefined);
	const entries = await Promise.all(
		annual.map(async ({ path, scenario }): Promise<[string, AssessedRange[]]> => {
			const csv = await pack.text(path);
			const long = longTerm.get(scenario);
			if (!long) throw new Error(`the AR6 pack has no long-term range for ${scenario}`);
			return [scenario, [long, averageAnnual(csv, 2021, 2040), averageAnnual(csv, 2041, 2060)]];
		})
	);
	return new Map(entries);
}
