// Reads the two data packs behind the budget and Kaya pages, checksums verified.

import { VerifiedPack } from '../packs/verified';
import type { Range } from './budget';

export const LIMITS = ['1.5', '1.7', '2.0'] as const;
/** Global warming limit in °C above 1850–1900, as the tables write it. */
export type Limit = (typeof LIMITS)[number];

export interface Assessment {
	id: string;
	label: string;
	/** The budget counts from the start of this year. */
	from: number;
	table: string;
	likelihoods: number[];
	/** GtCO2, one per likelihood. */
	budgets: Record<Limit, number[]>;
}

export interface Budgets {
	likelihoods: number[];
	ar6: Assessment;
	/** The yearly update with AR6's method. */
	update: Assessment;
	/** The Global Carbon Budget's figures, for a 50 % likelihood. */
	gcb: { from: number; ar6: Record<Limit, number>; update: Record<Limit, number>; average: Record<Limit, number> };
	/** Plus or minus, GtCO2. */
	uncertainties: { non_co2_mitigation: number; non_co2_forcing_and_response: number; historical_warming: number; recent_emissions: number; zero_emissions_commitment: number };
	/** °C per 1000 GtCO2, with the likely range. */
	tcre: Range;
}

export interface GlobalYear {
	year: number;
	/** GtCO2. */
	fossil: number;
	landUse: number;
	total: number;
	projected: boolean;
}

export interface WarmingYear {
	year: number;
	/** °C above 1850–1900: the mean of three attribution methods. */
	mean: number;
}

export interface KayaYear {
	year: number;
	population: number;
	/** International-$ at 2011 prices; NaN if not available. */
	gdp: number;
	/** MJ; NaN if not available. */
	energy: number;
	/** Mt, territorial, without land use. */
	co2: number;
	/** Mt, adjusted for trade; NaN if not available. */
	consumptionCo2: number;
}

export interface Country {
	/** ISO 3166-1 alpha-3, or `WLD` or `EU27`. */
	code: string;
	name: string;
	rows: KayaYear[];
}

/** Comma-separated rows by column name. The packs have no quoted cells; one would be an error. */
export function parseCsv(text: string): Record<string, string>[] {
	if (text.includes('"')) throw new Error('quoted cells are not supported');
	const [head, ...lines] = text.trimEnd().split('\n');
	const columns = head!.split(',');
	return lines.map((line, i) => {
		const cells = line.split(',');
		if (cells.length !== columns.length) throw new Error(`row ${i + 2} has ${cells.length} cells for ${columns.length} columns`);
		return Object.fromEntries(columns.map((c, k) => [c, cells[k]!]));
	});
}

const number = (cell: string | undefined): number => (cell ? Number(cell) : NaN);

export function parseBudgets(text: string): Budgets {
	const raw = JSON.parse(text);
	const assessment = (id: string): Assessment => {
		const found = raw.assessments.find((a: { id: string }) => a.id === id);
		if (!found) throw new Error(`the budget pack has no assessment "${id}"`);
		return { ...found, likelihoods: raw.likelihoods };
	};
	const { from, ar6_carried_forward: ar6, igcc_carried_forward: update, average } = raw.global_carbon_budget_2026;
	return {
		likelihoods: raw.likelihoods,
		ar6: assessment('ar6'),
		update: assessment('igcc2025'),
		gcb: { from, ar6, update, average },
		uncertainties: raw.ar6_uncertainties,
		tcre: { best: raw.tcre.best, low: raw.tcre.likely[0], high: raw.tcre.likely[1] }
	};
}

export const parseGlobal = (text: string): GlobalYear[] =>
	parseCsv(text).map((r) => {
		const [fossil, landUse] = [number(r.fossil_gtco2), number(r.land_use_gtco2)];
		return { year: number(r.year), fossil, landUse, total: fossil + landUse, projected: r.status === 'projection' };
	});

export const parseWarming = (text: string): WarmingYear[] => parseCsv(text).map((r) => ({ year: number(r.year), mean: number(r.mean_degc) }));

export function parseCountries(table: string, names: string): Country[] {
	const countries = new Map(parseCsv(names).map((r) => [r.code!, { code: r.code!, name: r.name!, rows: [] as KayaYear[] }]));
	for (const r of parseCsv(table)) {
		countries.get(r.code!)!.rows.push({
			year: number(r.year),
			population: number(r.population),
			gdp: number(r.gdp_million) * 1e6,
			energy: number(r.energy_tj) * 1e6,
			co2: number(r.co2_mt),
			consumptionCo2: number(r.consumption_co2_mt)
		});
	}
	return [...countries.values()];
}

export interface BudgetData {
	budgets: Budgets;
	history: GlobalYear[];
	warming: WarmingYear[];
}

/** Where a pack's manifest is: in a page, `(pack) => asset(`model-packs/${pack}/manifest.json`)`. */
export type ManifestUrl = (pack: 'ar6-budgets' | 'emissions-history') => string;

export async function loadBudgetData(manifest: ManifestUrl): Promise<BudgetData> {
	const [assessed, emissions] = await Promise.all([VerifiedPack.open(manifest('ar6-budgets')), VerifiedPack.open(manifest('emissions-history'))]);
	const [budgets, history, warming] = await Promise.all([assessed.text('budgets.json'), emissions.text('global.csv'), emissions.text('warming.csv')]);
	return { budgets: parseBudgets(budgets), history: parseGlobal(history), warming: parseWarming(warming) };
}

/** g CO2 per MJ of the coal that gives off the most. */
export const parseHighestCoal = (text: string): number => Math.max(...parseCsv(text).map((r) => number(r.g_co2_per_mj)));

export async function loadCountries(manifest: ManifestUrl): Promise<{ countries: Country[]; highestCoal: number }> {
	const pack = await VerifiedPack.open(manifest('emissions-history'));
	const [table, names, coal] = await Promise.all([pack.text('countries.csv'), pack.text('names.csv'), pack.text('coal.csv')]);
	return { countries: parseCountries(table, names), highestCoal: parseHighestCoal(coal) };
}
