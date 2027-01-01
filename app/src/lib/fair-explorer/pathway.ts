// An edited emissions pathway: a base scenario and what the visitor changed.
// Pure: it turns controls into yearly series, and those into the FaIR
// service's edits.
//
// Rules, which the page also states:
// - Years up to 2026 are never changed.
// - A decade value moves the pathway by the same amount it was moved from the
//   scenario, with the change interpolated in a straight line between decades
//   (and from zero in 2026). An untouched decade therefore keeps the
//   scenario's own year-to-year path.
// - After 2100 a change shrinks in proportion to the scenario's own emissions
//   of that kind, which every scenario in the pack takes to zero by 2250.
// - "Peak, then net zero" lets total CO2 follow the scenario to the peak year
//   and then fall in a straight line to zero, where it stays. Land use keeps
//   its own path; fossil CO2 makes up the difference. It is refused if total
//   CO2 is not above zero in the peak year: nothing would fall.
// - The other gases are multiplied by a factor that is phased in from 2026 and
//   applies in full from 2050.
// - CO2 stays within `CO2_LIMITS` and `MOST_REMOVED`; see there.

import type { EmissionsEdit, EmissionsTable } from '../models/fair';

export const LAST_KEPT_YEAR = 2026;
export const LAST_EMISSION_YEAR = 2299;
export const DECADES = [2030, 2040, 2050, 2060, 2070, 2080, 2090, 2100] as const;
export const PHASED_IN_BY = 2050;

export const SPECIES = { fossil: 'CO2 FFI', landUse: 'CO2 AFOLU', ch4: 'CH4', n2o: 'N2O', sulfur: 'Sulfur' } as const;
export type Sector = keyof typeof SPECIES;
export type CarbonSector = 'fossil' | 'landUse';
export type ScaledSector = 'ch4' | 'n2o' | 'sulfur';

/**
 * What a decade value may be, Gt CO2/yr. The pack's scenarios span −19.5 to 131
 * (fossil) and −4.4 to 7.7 (land use) after 2026; this leaves some room around them.
 */
export const CO2_LIMITS: Record<CarbonSector, { min: number; max: number }> = {
	fossil: { min: -25, max: 150 },
	landUse: { min: -10, max: 15 }
};
/**
 * The most CO2 a pathway may take out of the air on balance from 2027 to any
 * later year, Gt. SSP1-1.9 removes 661. At 1000 every member still has more CO2
 * than in 1850; far beyond it the carbon cycle is outside anything it was
 * calibrated on, and concentrations fall below zero.
 */
export const MOST_REMOVED = 1000;

export interface Pathway {
	/** Id of the base scenario. */
	scenario: string;
	/** Total CO2 follows the scenario to `peak`, then falls in a straight line to zero in `netZero`. */
	shape: { peak: number; netZero: number } | null;
	/** Change from the scenario (or from the shape) by decade, Gt CO2/yr. Missing means none. */
	fossil: Record<number, number>;
	landUse: Record<number, number>;
	/** Factors on the scenario's emissions, in full from 2050. */
	ch4: number;
	n2o: number;
	sulfur: number;
	internalVariability: boolean;
}

/** Yearly emissions of the editable species over the whole run. */
export interface Emissions {
	years: ArrayLike<number>;
	series: Record<Sector, Float64Array>;
}

export const preset = (scenario: string, internalVariability = false): Pathway => ({
	scenario,
	shape: null,
	fossil: {},
	landUse: {},
	ch4: 1,
	n2o: 1,
	sulfur: 1,
	internalVariability
});

const moved = (deltas: Record<number, number>) => Object.values(deltas).some((d) => d !== 0);

export const isEdited = (p: Pathway): boolean =>
	p.shape !== null || moved(p.fossil) || moved(p.landUse) || p.ch4 !== 1 || p.n2o !== 1 || p.sulfur !== 1;

export function emissionsFromTable(table: EmissionsTable): Emissions {
	const pick = (name: string) => {
		const values = table.series[name];
		if (!values) throw new Error(`the emissions table has no "${name}"`);
		return values;
	};
	return {
		years: table.years,
		series: { fossil: pick(SPECIES.fossil), landUse: pick(SPECIES.landUse), ch4: pick(SPECIES.ch4), n2o: pick(SPECIES.n2o), sulfur: pick(SPECIES.sulfur) }
	};
}

/** The change in `year`, interpolated between decades. Zero up to 2026, constant after 2100. */
export function interpolateChange(deltas: Record<number, number>, year: number): number {
	let from = { year: LAST_KEPT_YEAR, value: 0 };
	if (year <= from.year) return 0;
	for (const decade of DECADES) {
		const to = { year: decade, value: deltas[decade] ?? 0 };
		if (year <= to.year) return from.value + ((to.value - from.value) * (year - from.year)) / (to.year - from.year);
		from = to;
	}
	return from.value;
}

/** How much of a change made for 2100 is left in a later year. */
function remaining(base: Float64Array, start: number, year: number): number {
	if (year <= 2100) return 1;
	const at2100 = base[2100 - start]!;
	return at2100 === 0 ? 0 : Math.min(1, Math.max(0, base[year - start]! / at2100));
}

/**
 * The pathway's yearly emissions. Series that are not changed are the base's
 * own arrays. Throws if the peak and net-zero years cannot be had.
 */
export function applyPathway(base: Emissions, p: Pathway): Emissions {
	const start = base.years[0]!;
	const withChange = (own: Float64Array, source: Float64Array, deltas: Record<number, number>) =>
		moved(deltas) ? source.map((v, i) => (start + i <= LAST_KEPT_YEAR ? v : v + interpolateChange(deltas, start + i) * remaining(own, start, start + i))) : source;
	const scaled = (source: Float64Array, factor: number) =>
		factor === 1
			? source
			: source.map((v, i) => {
					const phase = Math.min(1, Math.max(0, (start + i - LAST_KEPT_YEAR) / (PHASED_IN_BY - LAST_KEPT_YEAR)));
					return v * (1 + (factor - 1) * phase);
				});

	const landUse = withChange(base.series.landUse, base.series.landUse, p.landUse);
	let fossil = base.series.fossil;
	if (p.shape) {
		const { peak, netZero } = p.shape;
		if (![peak, netZero].every(Number.isInteger) || peak < LAST_KEPT_YEAR || netZero <= peak || netZero > 2100) throw new Error(`Give a peak year from ${LAST_KEPT_YEAR} and a later net-zero year, at most 2100.`);
		const total = fossil[peak - start]! + landUse[peak - start]!;
		if (!(total > 0)) throw new Error(`Total CO₂ is already at or below zero in ${peak}, so there is nothing to bring down to net zero. Choose an earlier peak year.`);
		fossil = fossil.map((v, i) => {
			const year = start + i;
			return year <= peak ? v : total * Math.max(0, (netZero - year) / (netZero - peak)) - landUse[i]!;
		});
	}
	fossil = withChange(base.series.fossil, fossil, p.fossil);
	return {
		years: base.years,
		series: { fossil, landUse, ch4: scaled(base.series.ch4, p.ch4), n2o: scaled(base.series.n2o, p.n2o), sulfur: scaled(base.series.sulfur, p.sulfur) }
	};
}

const signed = (v: number) => String(v).replace('-', '−');

/** Why a pathway is not one to run, in words for the visitor; null if it is. */
export function pathwayProblem(base: Emissions, p: Pathway): string | null {
	if (!isEdited(p)) return null;
	let edited: Emissions;
	try {
		edited = applyPathway(base, p);
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
	for (const [sector, name] of [['fossil', 'Fossil'], ['landUse', 'Land-use']] as const) {
		const { min, max } = CO2_LIMITS[sector];
		for (const decade of DECADES) {
			const value = valueIn(edited, sector, decade);
			// Written so that NaN is refused too.
			if (!(value >= min - 1e-9 && value <= max + 1e-9)) return `${name} CO₂ in ${decade} must be from ${signed(min)} to ${max} Gt per year.`;
		}
	}
	let sum = 0;
	for (let year = LAST_KEPT_YEAR + 1; year <= LAST_EMISSION_YEAR; year += 1) {
		sum += valueIn(edited, 'fossil', year) + valueIn(edited, 'landUse', year);
		if (sum < -MOST_REMOVED) return `That would take more than ${MOST_REMOVED} Gt of CO₂ out of the air on balance after ${LAST_KEPT_YEAR}, further than this model can be trusted.`;
	}
	return null;
}

/** What the FaIR service needs to run the pathway: one series from 2027 for each species that changed. */
export function toEdits(base: Emissions, edited: Emissions): EmissionsEdit[] {
	const from = LAST_KEPT_YEAR + 1;
	return (Object.keys(SPECIES) as Sector[])
		.filter((sector) => edited.series[sector].some((v, i) => v !== base.series[sector][i]))
		.map((sector) => ({ kind: 'replace', species: SPECIES[sector], from, values: Array.from(edited.series[sector].subarray(from - base.years[0]!)) }));
}

export const valueIn = (e: Emissions, sector: Sector, year: number): number => e.series[sector][year - e.years[0]!]!;

export const totalCo2 = (e: Emissions): Float64Array => e.series.fossil.map((v, i) => v + e.series.landUse[i]!);

/** The pathway with one decade of one curve set to a value. */
export function setDecade(base: Emissions, p: Pathway, sector: CarbonSector, decade: number, value: number): Pathway {
	// Land use does not depend on the shape, but whether the shape is possible can depend on land use.
	const without = applyPathway(base, { ...p, shape: sector === 'landUse' ? null : p.shape, [sector]: {} });
	const change = value - valueIn(without, sector, decade);
	const deltas = { ...p[sector] };
	if (Math.abs(change) < 1e-9) delete deltas[decade];
	else deltas[decade] = change;
	return { ...p, [sector]: deltas };
}

export interface CarbonFacts {
	/** Year of the highest total CO2 from 2022 to 2100. */
	peakYear: number;
	peak: number;
	/** First year after 2026 with total CO2 at or below zero, up to 2100. */
	netZeroYear: number | null;
	/** Total CO2 from 2027 to 2100, Gt. */
	cumulative: number;
}

export function carbonFacts(e: Emissions): CarbonFacts {
	const total = totalCo2(e);
	const at = (year: number) => total[year - e.years[0]!]!;
	const facts: CarbonFacts = { peakYear: 2022, peak: at(2022), netZeroYear: null, cumulative: 0 };
	for (let year = 2022; year <= 2100; year += 1) {
		const value = at(year);
		if (value > facts.peak) Object.assign(facts, { peakYear: year, peak: value });
		if (year <= LAST_KEPT_YEAR) continue;
		facts.cumulative += value;
		if (facts.netZeroYear === null && value <= 1e-9) facts.netZeroYear = year;
	}
	return facts;
}

/** A short account of the edits, for labels: `SSP2-4.5, CO₂ falling from 2030 to net zero in 2060, CH₄ ×0.5`. */
export function describePathway(p: Pathway, scenarioLabel: string): string {
	const parts = [scenarioLabel];
	if (p.shape) parts.push(`CO₂ falling from ${p.shape.peak} to net zero in ${p.shape.netZero}`);
	if (moved(p.fossil)) parts.push('fossil CO₂ edited');
	if (moved(p.landUse)) parts.push('land-use CO₂ edited');
	for (const [name, factor] of [['CH₄', p.ch4], ['N₂O', p.n2o], ['SO₂', p.sulfur]] as const) if (factor !== 1) parts.push(`${name} ×${factor}`);
	if (p.internalVariability) parts.push('with natural variability');
	return parts.join(', ');
}
