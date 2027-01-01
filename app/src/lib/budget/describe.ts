// The FaIR cross-check of a sketched path as the run registry wants it.

import { describeFairRun } from '../models/fair/describe';
import type { FairRun, Period } from '../models/fair';
import { percentilesOf } from '../models/percentiles';
import type { PackIdentity } from '../packs/verified';
import type { NewRun } from '../session';
import { memberPeaks, type PathwayChoice } from './budget';

/** Percentiles of the members that the page shows. */
export const PERCENTILES = [5, 17, 50, 83, 95];

/** Each member's highest warming within the period, and the percentiles of those. The run must hold the members' warming. */
export function peakWarming(run: FairRun, { from, to }: Period): { peaks: Float64Array; peak: number[] } {
	const peaks = memberPeaks(run.series.warming!.members!, run.years, from, to);
	return { peaks, peak: percentilesOf(peaks, PERCENTILES) };
}

/** The run, the sketch its edits were made from, and the pack with the emissions of the years before the sketch. */
export function describeSketchRun(run: FairRun, sketch: PathwayChoice, within: Period, emissions: PackIdentity): NewRun {
	const described = describeFairRun(run, {
		also: peakWarming(run, within).peak.map((value, i) => ({ name: `peak warming ${within.from}-${within.to} p${PERCENTILES[i]}`, value, unit: '°C' }))
	});
	return { ...described, inputs: { ...described.inputs, sketch }, packs: [...described.packs, { ...emissions, files: ['global.csv'] }] };
}
