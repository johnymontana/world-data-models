// How the latitude model gets from one climate to the next, for the worker.

import type { Ebm, LatitudeRequest, LatitudeState } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';

/** °C. Every latitude this close to the equilibrium counts as having arrived. */
export const SETTLED_WITHIN = 0.05;
/** Steps per year of the run in time. */
const STEPS_PER_YEAR = 20;
const SHORTEST = 20;
const LONGEST = 1280;
/** Points of the history handed back, besides the start. */
const POINTS = 400;

export interface Passage {
	/** The equilibrium the model ends in from this start. */
	climate: LatitudeState;
	/** Years since the change, and the global mean in °C then. */
	years: Float64Array;
	globalMean: Float64Array;
	/** The first year from which the global mean stays within `SETTLED_WITHIN` of the equilibrium; null if the run ends before it has settled. */
	settledAfter: number | null;
}

/**
 * The equilibrium and the run in time towards it. The run lasts 20 years, and
 * twice as long again and again until it has arrived: just past a tipping
 * point sunlight and heat loss nearly cancel, and that takes centuries.
 */
export function passage(ebm: Ebm, request: LatitudeRequest): Passage {
	const climate = ebm.equilibrium(request);
	for (let length = SHORTEST; ; length *= 2) {
		const steps = length * STEPS_PER_YEAR;
		const run = ebm.transient({ ...request, stepYears: 1 / STEPS_PER_YEAR, steps });
		const arrived = climate.temperature.every((t, i) => Math.abs(run.temperature[i]! - t) < SETTLED_WITHIN);
		if (!arrived && length < LONGEST) continue;
		const mean = run.history.globalMean;
		let first = mean.length;
		while (first > 0 && Math.abs(mean[first - 1]! - climate.globalMean) < SETTLED_WITHIN) first -= 1;
		const thin = (values: ArrayLike<number>) => Float64Array.from({ length: POINTS + 1 }, (_, i) => values[(i * steps) / POINTS]!);
		return { climate, years: thin(run.history.years), globalMean: thin(mean), settledAfter: arrived ? run.history.years[first]! : null };
	}
}
