// The current year, place, emissions path and latest FaIR run, shared by
// every page. See docs/architecture/app-foundation.md for
// the contract; `session()` in ./index is the app's instance.

import { isAbort, type RunControl } from '../models/fair/service';
import type { EmissionsPath, FairRequest, FairRun } from '../models/fair/types';
import { placeProblem, yearProblem, type Place } from './selection';
import { writable, type Readable } from './store';

export interface SessionState {
	/** The path chosen last. `run` may still belong to the one before: check `status`. */
	path: EmissionsPath;
	/**
	 * - `idle`: nothing has been run in this tab;
	 * - `running`: `path` is being run; `run` is the previous result, or null;
	 * - `ready`: `run` is the result for `path`;
	 * - `failed`: the run for `path` failed with `error`; `run` is the previous result, or null.
	 */
	status: 'idle' | 'running' | 'ready' | 'failed';
	run: FairRun | null;
	error: string | null;
}

/** Request options besides the path. `warming` is always among the outputs. */
export type SessionRunOptions = Omit<FairRequest, 'scenario' | 'edits'>;

type Runner = (request: FairRequest, control: RunControl) => Promise<FairRun>;

export const DEFAULT_PATH: EmissionsPath = { scenario: 'ssp245' };

export class Session {
	private readonly state = writable<SessionState>({ path: DEFAULT_PATH, status: 'idle', run: null, error: null });
	private readonly selectedYear = writable(2050);
	private readonly selectedPlace = writable<Place | null>(null);
	private sequence = 0;
	private options: SessionRunOptions = {};

	constructor(private readonly runner: Runner) {}

	/** Subscribe to this from any page: `const { current } = session()`, then `$current`. */
	get current(): Readable<SessionState> {
		return this.state;
	}

	// Browsing a result must not notify subscribers to the path or rerun it.
	get year(): Readable<number> {
		return this.selectedYear;
	}

	get place(): Readable<Place | null> {
		return this.selectedPlace;
	}

	setYear(year: number): void {
		const problem = yearProblem(year);
		if (problem) throw new RangeError(problem);
		if (year !== this.selectedYear.get()) this.selectedYear.set(year);
	}

	setPlace(place: Place | null): void {
		const problem = placeProblem(place);
		if (problem) throw new RangeError(problem);
		// Keep only the reference, even if a page passed an entire region.
		if (!place) this.selectedPlace.set(null);
		else if (place.kind === 'point') {
			this.selectedPlace.set(Object.freeze({ kind: place.kind, name: place.name, lon: place.lon, lat: place.lat }));
		} else {
			this.selectedPlace.set(Object.freeze({ kind: place.kind, name: place.name, key: place.key }));
		}
	}

	/**
	 * Make `path` current and run it. Latest wins: if another path is chosen
	 * before this one finishes, this resolves to null and changes nothing. Also
	 * null if the run failed; the state then holds the error.
	 */
	async select(path: EmissionsPath, options: SessionRunOptions = {}): Promise<FairRun | null> {
		const mine = ++this.sequence;
		this.options = options;
		const { run } = this.state.get();
		this.state.set({ path, status: 'running', run, error: null });
		const outputs = [...new Set(['warming' as const, ...(options.outputs ?? [])])];
		try {
			const result = await this.runner({ ...options, ...path, outputs }, { supersede: 'session' });
			if (mine !== this.sequence) return null;
			this.state.set({ path, status: 'ready', run: result, error: null });
			return result;
		} catch (err) {
			if (mine !== this.sequence || isAbort(err)) return null;
			this.state.set({ path, status: 'failed', run, error: err instanceof Error ? err.message : String(err) });
			return null;
		}
	}

	/**
	 * For a page that only reads: run the current path if nothing has been run
	 * yet. Does nothing if a run exists, is under way or has failed.
	 */
	async ensureRun(): Promise<void> {
		if (this.state.get().status === 'idle') await this.select(this.state.get().path, this.options);
	}
}
