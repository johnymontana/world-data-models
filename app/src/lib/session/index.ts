// The app's session: one per tab, shared by every page.

import { fairService } from '../models/fair';
import type { FairRun } from '../models/fair/types';
import { openStore, sharedConstellation } from '../runtime/shared';
import { Session } from './current';
import { RunRegistry, type NewRun } from './run-registry';

let current: Session | undefined;
let registry: RunRegistry | undefined;

/** The current emissions path and its latest run. */
export function session(): Session {
	return (current ??= new Session((request, control) => fairService().run(request, control)));
}

/** The record of runs in the `workspace` store. Opens the store on first use. */
export function runRegistry(): RunRegistry {
	return (registry ??= new RunRegistry(sharedConstellation(), () => openStore('workspace')));
}

/** A FaIR run as the registry wants it: each period summary of each output is a result. */
export function describeFairRun(run: FairRun): NewRun {
	const { scenario, ...inputs } = run.inputs;
	return {
		model: run.model,
		scenario: { id: scenario, label: run.scenario.label },
		inputs,
		packs: run.packs,
		summary: Object.values(run.series).flatMap((s) =>
			s ? s.periods.flatMap((p) => s.percentiles.map((q, k) => ({ name: `${s.id} ${p.from}-${p.to} p${q}`, value: p.values[k]!, unit: s.unit }))) : []
		)
	};
}

export { DEFAULT_PATH, type Session, type SessionRunOptions, type SessionState } from './current';
export type { NewRun, Pin, RecordedRun, RunList, RunRegistry, RunSummary } from './run-registry';
export type { Readable } from './store';
