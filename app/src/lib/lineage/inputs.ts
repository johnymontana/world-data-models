// A run's inputs as labelled lines of text. The exact values are shown beside
// them as JSON; these lines are for reading.

import type { EmissionsEdit, FairInputs } from '../models/fair/types';
import type { Alignment, Years } from '../observations/series';
import type { NewRun } from '../session/run-registry';

export interface InputLine {
	label: string;
	value: string;
}

const LABELS: Record<string, [label: string, unit: string]> = {
	solarConstant: ['Solar constant', 'W m⁻²'],
	obliquity: ['Tilt of the axis', '°'],
	eccentricity: ['Eccentricity of the orbit', ''],
	emissionAtZero: ['Heat sent to space at 0 °C', 'W m⁻²'],
	emissionSlope: ['and for each degree', 'W m⁻² K⁻¹'],
	co2: ['CO₂', 'ppm'],
	co2Reference: ['Reference CO₂', 'ppm'],
	albedoMean: ['Albedo without ice', ''],
	albedoGradient: ['Albedo, rise towards the poles', ''],
	albedoIce: ['Albedo of ice', ''],
	freezing: ['Ice forms below', '°C'],
	diffusivity: ['Heat transport', 'W m⁻² K⁻¹'],
	waterDepth: ['Depth of the water layer', 'm'],
	surfaceCapacity: ['Heat capacity, surface', 'W yr m⁻² K⁻¹'],
	deepCapacity: ['Heat capacity, deep ocean', 'W yr m⁻² K⁻¹'],
	feedback: ['Feedback parameter', 'W m⁻² K⁻¹'],
	exchange: ['Ocean heat uptake', 'W m⁻² K⁻¹'],
	efficacy: ['Efficacy of ocean uptake', ''],
	doublingForcing: ['Forcing of a doubling of CO₂', 'W m⁻²'],
	bands: ['Latitude bands', ''],
	settledWithin: ['Counts as settled within', '°C'],
	variable: ['Swept', ''],
	first: ['From', ''],
	last: ['To, and back', ''],
	start: ['Started from', ''],
	points: ['Values on each way', ''],
	forcing: ['Forcing', ''],
	sketch: ['CO₂ made from your sketch', ''],
	turnover: ['Made from the stock of equipment', ''],
	place: ['Study area', ''],
	neighbours: ['Neighbours per cell', ''],
	datum: ['Vertical datum', ''],
	gaugePeriod: ['Gauge baseline years', ''],
	riseMm: ['Change from the gauge baseline', 'mm'],
	waterMm: ['Water height in the vertical datum', 'mm'],
	projectionYear: ['AR6 projection year', ''],
	quantile: ['Assessed quantile', '']
};

/** Shortest text that is still clearly the number; the JSON has every digit. */
const number = (value: number): string => String(Number(value.toPrecision(6))).replace('-', '−');

export function describeEdit(edit: EmissionsEdit): string {
	if (edit.kind === 'scale') return `${edit.species} times ${number(edit.factor)}, ${edit.from} to ${edit.to}`;
	const { species, from, values } = edit;
	if (values.length === 0) return `${species}: no values`;
	return `${species} replaced, ${from} to ${from + values.length - 1}: ${number(values[0]!)} in the first year, ${number(values.at(-1)!)} in the last`;
}

/** With whatever a page added to them, such as the settings that an edit was made from. */
function fairLines({ edits, baseline, members, internalVariability, ...added }: Omit<FairInputs, 'scenario'>): InputLine[] {
	return [
		...(edits.length === 0 ? [{ label: 'Edits', value: 'none: the scenario’s own emissions' }] : edits.map((e, i) => ({ label: `Edit ${i + 1}`, value: describeEdit(e) }))),
		{ label: 'Warming relative to', value: baseline ? `each member’s mean over ${baseline.from}–${baseline.to}` : 'the model’s start in 1750' },
		{ label: 'Ensemble members', value: `${members.count}, from number ${members.start + 1}` },
		{ label: 'Natural variability', value: internalVariability ? 'yes, from the members’ own seeds' : 'no' },
		...Object.entries(added).flatMap(([key, value]) => line(key, value))
	];
}

const START: Record<string, string> = { hot: 'the climate without ice', today: 'the climate with ice caps', snowball: 'the snowball' };
const SWEPT: Record<string, string> = { hot: 'no ice', today: 'ice caps', snowball: 'ice everywhere' };

function forcingLines(forcing: Record<string, unknown>): InputLine[] {
	if (forcing.kind === 'step') return [{ label: 'Forcing', value: `${number(forcing.level as number)} W m⁻² at once, held for ${forcing.years} years` }];
	if (forcing.kind === 'ramp') return [{ label: 'Forcing', value: `rising to ${number(forcing.level as number)} W m⁻² over ${forcing.rampYears} years, then held to year ${forcing.years}` }];
	const model = forcing.model as { crate: string; version: string; sha256: string };
	const sources = forcing.aerosols ? 'total forcing and aerosol forcing separately' : 'total forcing';
	return [
		{ label: 'Forcing', value: `${sources} of a FaIR run, percentile ${forcing.percentile} of its members in each year` },
		...(forcing.aerosols ? [{ label: 'Aerosol forcing', value: 'Sum of aerosol–radiation and aerosol–cloud interactions within each member' }] : []),
		{ label: 'Module of that FaIR run', value: `${model.crate} ${model.version}, SHA-256 ${model.sha256}` },
		...fairLines(forcing.inputs as Omit<FairInputs, 'scenario'>).map(({ label, value }) => ({ label: `FaIR: ${label}`, value }))
	];
}

function line(key: string, value: unknown): InputLine[] {
	const [label, unit] = LABELS[key] ?? [key, ''];
	if (typeof value === 'number') return [{ label, value: number(value) + (unit && ` ${unit}`) }];
	if (key === 'sensitivities' && Array.isArray(value)) {
		return [
			{ label: 'Sensitivities (°C)', value: value.join(', ') },
			{ label: 'Feedback parameter', value: 'Forcing of a doubling of CO₂ divided by each sensitivity' }
		];
	}
	if (key === 'factors' && Array.isArray(value)) {
		return [
			{ label: 'Aerosol factors', value: value.join(', ') },
			{ label: 'Response at each factor', value: 'Response to total forcing plus (factor − 1) times the response to aerosol forcing alone' }
		];
	}
	if ((key === 'baseline' || key === 'late') && value && typeof value === 'object') {
		const { from, to } = value as Years;
		return [{ label: key === 'baseline' ? 'Two-layer warming relative to' : 'Late-century mean', value: `${from}–${to}` }];
	}
	if (key === 'alignment' && value && typeof value === 'object') {
		const { anchor, baseline, overlap } = value as Alignment;
		return [{
			label: 'Observed temperatures',
			value: `Relative to ${baseline.from}–${baseline.to}. Shorter records are aligned to ${anchor} over ${overlap.from}–${overlap.to}.`
		}];
	}
	if (key === 'start' && typeof value === 'string') return [{ label, value: SWEPT[value] ?? value }];
	if (key === 'start' && value && typeof value === 'object') {
		const { reference, temperature } = value as { reference?: string; temperature?: number[] };
		if (reference) return [{ label, value: `${START[reference] ?? reference} of the default settings` }];
		if (temperature) return [{ label, value: `the climate on screen before: a temperature for each of ${temperature.length} bands` }];
	}
	if (key === 'sketch' && value && typeof value === 'object') {
		const { shape, cutsFrom, netZero } = value as { shape: string; cutsFrom: number; netZero: number };
		return [{ label, value: `${shape}, cuts from ${cutsFrom}, net zero in ${netZero}; the years before it, from 2022, are the recorded emissions` }];
	}
	if (key === 'variable' && typeof value === 'string') return [{ label, value: LABELS[value]?.[0] ?? value }];
	return [{ label, value: typeof value === 'string' ? value : JSON.stringify(value) }];
}

/** Every input, in words. A model this file does not know gets its own field names. */
export function inputLines({ model, inputs }: Pick<NewRun, 'model' | 'inputs'>): InputLine[] {
	if (model.name === 'fair') return fairLines(inputs as Omit<FairInputs, 'scenario'>);
	return Object.entries(inputs).flatMap(([key, value]) => {
		if (key === 'run') return [];
		if (key === 'params') return Object.entries(value as object).flatMap(([k, v]) => line(k, v));
		if (key === 'forcing' && model.name === 'two-layer-ebm') return forcingLines(value as Record<string, unknown>);
		return line(key, value);
	});
}
