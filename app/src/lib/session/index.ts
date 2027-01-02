// The app's session: one per tab, shared by every page.

import { fairService } from '../models/fair';
import { openStore, sharedConstellation } from '../runtime/shared';
import { Session } from './current';
import { RunRegistry } from './run-registry';

let current: Session | undefined;
let registry: RunRegistry | undefined;

/** The selected year and place, the current emissions path and its latest run. */
export function session(): Session {
	return (current ??= new Session((request, control) => fairService().run(request, control)));
}

/** The record of runs in the `workspace` store. Opens the store on first use. */
export function runRegistry(): RunRegistry {
	return (registry ??= new RunRegistry(sharedConstellation(), () => openStore('workspace')));
}

export { describeFairRun } from '../models/fair/describe';
export { DEFAULT_PATH, type Session, type SessionRunOptions, type SessionState } from './current';
export type { NewRun, Pin, RecordedRun, RunFilter, RunKinds, RunList, RunRegistry, RunSummary, UsedPack } from './run-registry';
export type { Readable } from './store';
export { clampYear, placeProblem, yearProblem, type Place } from './selection';
