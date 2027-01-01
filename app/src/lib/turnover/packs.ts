// Reads the pack behind the stock-turnover page, checksums verified.

import type { LicenceEntry } from '../packs/licence';
import { VerifiedPack, type PackIdentity } from '../packs/verified';
import type { Equipment, Shape } from './turnover';

/** A default, with the `sources` entry it comes from and how. */
export interface Cited {
	value: number;
	source: string;
	note: string;
}

/** The quantities of a case that have a source. */
export const CITED = ['meanLifetime', 'spread', 'stock', 'intensity'] as const;
export type CitedKey = (typeof CITED)[number];

export interface Case extends Record<CitedKey, Cited> {
	id: string;
	label: string;
	/** In a sentence: "cars". */
	thing: string;
	/** Of the stock. */
	unit: string;
	intensityUnit: string;
}

export interface Source extends LicenceEntry {
	title: string;
	doi: string;
	where: string;
	attribution: string;
}

/** Positions of the controls. Not data. */
export interface StartingChoices {
	cleanBy: number;
	shape: Shape;
	growth: number;
	retireAt: number;
}

export interface TurnoverData {
	cases: Case[];
	start: StartingChoices;
	sources: Record<string, Source>;
	identity: PackIdentity;
}

export function parseCases(text: string): Pick<TurnoverData, 'cases' | 'start'> {
	const raw = JSON.parse(text);
	const { clean_by, shape, growth, retire_at } = raw.starting_choices;
	return {
		cases: raw.cases.map((c: Record<string, unknown>) => ({
			id: c.id,
			label: c.label,
			thing: c.thing,
			unit: c.unit,
			intensityUnit: c.intensity_unit,
			meanLifetime: c.mean_lifetime,
			spread: c.spread,
			stock: c.stock,
			intensity: c.intensity
		})),
		start: { cleanBy: clean_by, shape, growth, retireAt: retire_at }
	};
}

export async function loadTurnoverData(manifestUrl: string): Promise<TurnoverData> {
	const pack = await VerifiedPack.open<{ files: { path: string; sources?: Record<string, Source> }[] }>(manifestUrl);
	const parsed = parseCases(await pack.text('cases.json'));
	const sources = pack.manifest.files.find((f) => f.path === 'cases.json')?.sources ?? {};
	for (const c of parsed.cases) for (const key of CITED) if (!sources[c[key].source]) throw new Error(`the pack does not say where the ${key} of ${c.id} comes from`);
	return { ...parsed, sources, identity: { name: 'stock-turnover', sha256: pack.sha256 } };
}

export const defaultsOf = (c: Case, { growth }: StartingChoices): Equipment => ({
	meanLifetime: c.meanLifetime.value,
	spread: c.spread.value,
	stock: c.stock.value,
	intensity: c.intensity.value,
	growth
});
