// Runs of the energy balance models as the run registry wants them. What is in
// `inputs` is enough to run the model again and get the same numbers, which
// app/src/lib/lineage/recorded-runs.test.ts does.

import type { LatitudeParams, StartName, SweepRequest, SweepRun, TwoLayerParams, TwoLayerRun } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import type { NewRun, RunSummary } from '../../session/run-registry';
import { domainSummary } from '../fair/describe';
import type { FairRun, Period } from '../fair/types';
import { SETTLED_WITHIN, type Passage } from './passage';

/** The module that ran: `modelModule('wdm-ebm')`. */
export interface EbmModule {
	crate: string;
	version: string;
	sha256: string;
}

/** The wrapper's default, which the pages use. */
const BANDS = 180;

const model = ({ crate, version, sha256 }: EbmModule, name: 'budyko-ebm' | 'two-layer-ebm') => ({ crate, version, sha256, name });

// ---- the latitude model ----

/** Where a climate started: the equilibrium of a named start with the default settings, or a temperature (°C) for each band from south to north. */
export type PassageStart = { reference: StartName } | { temperature: number[] };

/** A climate and the way to it. `params` must be complete. */
export function describePassageRun(module: EbmModule, asked: { params: LatitudeParams; start: PassageStart }, { climate, settledAfter }: Passage): NewRun {
	const { budget } = climate;
	return {
		model: model(module, 'budyko-ebm'),
		scenario: null,
		inputs: { run: 'passage', params: asked.params, start: asked.start, bands: BANDS, settledWithin: SETTLED_WITHIN },
		packs: [],
		summary: [
			{ name: 'global mean temperature', value: climate.globalMean, unit: '°C' },
			{ name: 'ice edge, north', value: climate.iceLineNorth, unit: '° latitude' },
			...(['insolation', 'reflected', 'absorbed', 'emitted', 'imbalance'] as const).map((key) => ({ name: `global mean ${key}`, value: budget[key], unit: 'W m⁻²' })),
			{ name: 'largest heat transport', value: Math.max(...climate.transport), unit: 'PW' },
			// Left out if it had not settled when the run ended.
			...(settledAfter === null ? [] : [{ name: 'settled after', value: settledAfter, unit: 'years' }])
		]
	};
}

/** A sweep there and back. The swept parameter's own setting decides nothing, so it is left out. */
export function describeSweepRun(module: EbmModule, asked: Required<Omit<SweepRequest, 'params' | 'bands'>> & { params: LatitudeParams }, run: SweepRun): NewRun {
	const { variable, first, last, start, points } = asked;
	const { [variable]: _swept, ...params } = asked.params;
	const unit = variable === 'co2' ? 'ppm' : 'W m⁻²';
	return {
		model: model(module, 'budyko-ebm'),
		scenario: null,
		inputs: { run: 'sweep', params, variable, first, last, start, points, bands: BANDS },
		packs: [],
		summary: [
			...run.tippings.map((t, i) => ({ name: `tipping point ${i + 1}, way ${t.leg}, ${t.from} to ${t.to}`, value: t.at, unit })),
			{ name: 'global mean at the start', value: run.out.globalMean[0]!, unit: '°C' },
			{ name: 'global mean at the turn', value: run.out.globalMean.at(-1)!, unit: '°C' },
			{ name: 'global mean back at the start', value: run.back.globalMean[0]!, unit: '°C' }
		]
	};
}

// ---- the two-layer model ----

/** A forcing given by a formula, W m⁻² at the start of each year from 0 to `years`. */
export type SimpleForcing = { kind: 'step'; level: number; years: number } | { kind: 'ramp'; level: number; years: number; rampYears: number };

export function forcingOf(forcing: SimpleForcing): { years: Float64Array; forcing: Float64Array } {
	const years = Float64Array.from({ length: forcing.years + 1 }, (_, i) => i);
	return { years, forcing: years.map((t) => (forcing.kind === 'step' ? forcing.level : forcing.level * Math.min(t / forcing.rampYears, 1))) };
}

/** Mean over calendar years, where a year is the average of its two ends, as in the FaIR service. `first` is the year of `values[0]`. */
export function yearsMean(values: Float64Array, first: number, { from, to }: Period): number {
	let sum = 0;
	for (let i = from - first; i <= to - first; i += 1) sum += (values[i]! + values[i + 1]!) / 2;
	return sum / (to - from + 1);
}

export const PREINDUSTRIAL: Period = { from: 1850, to: 1900 };
export const LATE_CENTURY: Period = { from: 2081, to: 2100 };

/**
 * `forcing` is a formula, or the FaIR run whose median total forcing was used.
 * Then the scenario and the packs are that run's, and its inputs and module are
 * part of these inputs.
 */
export function describeTwoLayerRun(module: EbmModule, asked: { params: TwoLayerParams; doublingForcing: number; forcing: SimpleForcing | FairRun }, run: TwoLayerRun): NewRun {
	const fair = 'series' in asked.forcing ? asked.forcing : null;
	const last = run.surface.length - 1;
	const start = fair ? fair.years[0]! : 0;
	const at = (name: string, values: Float64Array, unit: string): RunSummary => ({ name: `${name}, year ${start + last}`, value: values[last]!, unit });
	let forcing: object = asked.forcing;
	if (fair) {
		const { scenario: _scenario, ...inputs } = fair.inputs;
		const { crate, version, sha256 } = fair.model;
		forcing = { kind: 'fair', output: 'forcing', percentile: 50, model: { crate, version, sha256 }, inputs };
	}
	return {
		model: model(module, 'two-layer-ebm'),
		scenario: fair && { id: fair.scenario.id, label: fair.scenario.label },
		inputs: { run: 'twoLayer', params: asked.params, doublingForcing: asked.doublingForcing, forcing },
		packs: fair?.packs ?? [],
		summary: [
			...(fair
				? [{ name: 'warming 2081–2100 relative to the 1850–1900 mean', value: yearsMean(run.surface, start, LATE_CENTURY) - yearsMean(run.surface, start, PREINDUSTRIAL), unit: '°C' }]
				: []),
			{ name: 'climate sensitivity (ECS)', value: run.ecs, unit: '°C' },
			{ name: 'transient response (TCR)', value: run.tcr, unit: '°C' },
			{ name: 'fast time scale', value: run.fastTime, unit: 'years' },
			{ name: 'slow time scale', value: run.slowTime, unit: 'years' },
			at(`surface temperature change since year ${start}`, run.surface, '°C'),
			at(`deep-ocean temperature change since year ${start}`, run.deep, '°C'),
			at('imbalance', run.imbalance, 'W m⁻²'),
			...(fair ? domainSummary(fair) : [])
		]
	};
}
