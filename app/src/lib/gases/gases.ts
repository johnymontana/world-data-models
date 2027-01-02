// National emissions by gas, from packs/emissions-by-gas (PRIMAP-hist).
// Non-commercial and share-alike: show its licence label wherever its numbers are.

import { fixed } from '../charts/data';
import { VerifiedPack } from '../packs/verified';
import type { LicenceEntry } from '../packs/licence';

/** The parts that add up to the total. The dataset gives the fluorinated gases one sum in CO2 equivalents. */
export const GASES = ['co2', 'ch4', 'n2o', 'fgases'] as const;
export type Gas = (typeof GASES)[number];

/** Keep a positive amount or share distinct from zero at the column's precision. */
export function gasFormat(digits: number): (value: number) => string {
	const format = fixed(digits);
	const half = 0.5 / 10 ** digits;
	const below = `<${half.toFixed(digits + 1)}`;
	return (value) => {
		if (value === 0) return '0';
		if (value > 0 && value < half) return below;
		// At the boundary, toFixed can round down because of binary representation.
		if (value === half) return format(2 * half);
		return format(value);
	};
}

export interface GasYear {
	year: number;
	/** Mt of CO2 equivalent, by the metric in `Context`. `fgases` is NaN if the dataset has no series. */
	co2e: Record<Gas, number>;
	/** Mt of CO2 equivalent: the dataset's own total, which equals the sum of the parts within three significant digits. */
	total: number;
	/** kt of the gas itself; the fluorinated gases have no joint mass. */
	mass: Record<'co2' | 'ch4' | 'n2o', number>;
}

/** Numbers quoted beside the emissions, each with its source in the manifest. */
export interface Context {
	metric: { id: string; label: string; gwp100: Record<'CH4' | 'N2O', number>; gwp20: Record<'CH4' | 'N2O', number> };
	/** Plus or minus, percent. */
	uncertainty: {
		/** Lowest and highest for world totals, as the dataset's own paper indicates them. */
		dataset: Record<Gas | 'total', [low: number, high: number]>;
		/** World totals and single countries, as a later review gives them for other inventories. */
		world: Record<Gas, number>;
		national: Record<'ch4' | 'n2o', { oecd: number; other: number }>;
	};
}

/** The manifest's entry for the table. */
export interface SourceInfo extends LicenceEntry {
	path: string;
	attribution: string;
	source: { doi: string; version: string };
}

/** Not countries: the world and the European Union. */
const AGGREGATES = new Set(['WLD', 'EU27']);

const number = (cell: string): number => (cell === '' ? NaN : Number(cell));

/** The table, kept as text and read one country at a time: it has 57,000 rows. */
export class GasTable {
	private readonly columns: string[];
	private readonly lines = new Map<string, string[]>();

	constructor(text: string) {
		const [head, ...lines] = text.trimEnd().split('\n');
		this.columns = head!.split(',');
		for (const line of lines) {
			const code = line.slice(0, line.indexOf(','));
			const rows = this.lines.get(code);
			if (rows) rows.push(line);
			else this.lines.set(code, [line]);
		}
	}

	private parse(line: string): GasYear {
		const cells = line.split(',');
		const at = (column: string) => {
			const i = this.columns.indexOf(column);
			if (i < 0) throw new Error(`the emissions table has no column ${column}`);
			return number(cells[i]!);
		};
		return {
			year: at('year'),
			co2e: { co2: at('co2_kt') / 1000, ch4: at('ch4_kt_co2e') / 1000, n2o: at('n2o_kt_co2e') / 1000, fgases: at('fgases_kt_co2e') / 1000 },
			total: at('total_kt_co2e') / 1000,
			mass: { co2: at('co2_kt'), ch4: at('ch4_kt'), n2o: at('n2o_kt') }
		};
	}

	/** In order of year; empty if the dataset does not have the country. */
	rows(code: string): GasYear[] {
		return (this.lines.get(code) ?? []).map((line) => this.parse(line));
	}

	/** The latest year of every country and territory. */
	latest(): Map<string, GasYear> {
		return new Map([...this.lines].filter(([code]) => !AGGREGATES.has(code)).map(([code, lines]) => [code, this.parse(lines.at(-1)!)]));
	}

	/** One country's rows as they are in the pack, with the metric, the source and its licence on each. */
	toCsv(code: string, metric: string, info: SourceInfo, licence: string): string {
		const quoted = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
		const about = [metric, licence, info.attribution].map(quoted).join(',');
		return [`${this.columns.join(',')},co2e_metric,licence,citation`, ...(this.lines.get(code) ?? []).map((line) => `${line},${about}`)].join('\n') + '\n';
	}
}

/** The sum of the parts that the dataset has. */
export const sumOf = (row: GasYear): number => GASES.reduce((t, g) => t + (Number.isFinite(row.co2e[g]) ? row.co2e[g] : 0), 0);

/** The part of all emissions, in CO2 equivalents, that is not CO2: 0 to 1. */
export const otherShare = (row: GasYear): number => 1 - row.co2e.co2 / sumOf(row);

/** Place from the highest, 1 first, equal values sharing one. Null for what is not among them. */
export function placeOf(code: string, rows: ReadonlyMap<string, GasYear>, value: (row: GasYear) => number): number | null {
	const own = rows.get(code);
	if (!own) return null;
	const mine = value(own);
	return 1 + [...rows.values()].filter((row) => value(row) > mine).length;
}

export interface GasData {
	table: GasTable;
	latest: Map<string, GasYear>;
	context: Context;
	info: SourceInfo;
}

export async function loadGases(manifestUrl: string): Promise<GasData> {
	const pack = await VerifiedPack.open<{ files: SourceInfo[] }>(manifestUrl);
	const [text, context] = await Promise.all([pack.text('emissions.csv'), pack.text('context.json')]);
	const table = new GasTable(text);
	return { table, latest: table.latest(), context: JSON.parse(context), info: pack.manifest.files.find((f) => f.path === 'emissions.csv')! };
}
