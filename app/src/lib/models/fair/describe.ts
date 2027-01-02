// A FaIR run as the run registry wants it.

import type { NewRun, RunSummary } from '../../session/run-registry';
import type { FairRun, Period } from './types';

export interface FairDescription {
	/** Only these of the run's periods: for a run that was asked for every year. Default all. */
	periods?: Period[];
	/** Numbers the page worked out from the run itself. They must follow from the inputs. */
	also?: RunSummary[];
}

const OUTSIDE = 'FaIR members outside the model range';
const FIRST = 'First year outside the FaIR model range';
const TOTAL = 'FaIR members in the run';

/** Also used by pages that use this run as an input to another model. */
export function domainSummary({ inputs, domain }: FairRun): RunSummary[] {
	const flags = [{ name: OUTSIDE, value: domain.count, unit: 'members' }];
	if (domain.firstYear !== null) {
		flags.push({ name: FIRST, value: domain.firstYear, unit: 'year' });
		flags.push({ name: TOTAL, value: inputs.members.count, unit: 'members' });
	}
	return flags;
}

/** The registry keeps summaries for both direct and derived runs. Older records lack these fields. */
export function recordedWarning({ summary }: Pick<NewRun, 'summary'>) {
	const value = (name: string) => summary.find((s) => s.name === name)?.value;
	const count = value(OUTSIDE);
	const firstYear = value(FIRST);
	const total = value(TOTAL);
	return count && firstYear !== undefined && total ? { domain: { count, firstYear }, inputs: { members: { count: total } } } : null;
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
			),
			...domainSummary(run)
		]
	};
}
