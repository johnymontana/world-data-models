// A FaIR run as the run registry wants it.

import type { NewRun, RunSummary } from '../../session/run-registry';
import type { FairRun, Period } from './types';

export interface FairDescription {
	/** Only these of the run's periods: for a run that was asked for every year. Default all. */
	periods?: Period[];
	/** Numbers the page worked out from the run itself. They must follow from the inputs. */
	also?: RunSummary[];
}

/** Each period summary of each output is a result. */
export function describeFairRun(run: FairRun, { periods, also = [] }: FairDescription = {}): NewRun {
	const { scenario, ...inputs } = run.inputs;
	const { crate, version, sha256 } = run.model;
	const wanted = (p: Period) => !periods || periods.some((q) => q.from === p.from && q.to === p.to);
	return {
		model: { crate, version, sha256, name: 'fair' },
		scenario: { id: scenario, label: run.scenario.label },
		inputs,
		packs: run.packs,
		summary: [
			...also,
			...Object.values(run.series).flatMap((s) =>
				s ? s.periods.filter(wanted).flatMap((p) => s.percentiles.map((q, k) => ({ name: `${s.id} ${p.from}-${p.to} p${q}`, value: p.values[k]!, unit: s.unit }))) : []
			)
		]
	};
}
