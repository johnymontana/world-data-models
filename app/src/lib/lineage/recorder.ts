// Records the runs behind what a page shows, once the visitor has settled.
// One recorder for each result on the page; the panel takes its state.

import type { NewRun, RecordedRun, RunRegistry } from '../session/run-registry';
import { writable, type Readable } from '../session/store';

/** A result is recorded when nothing has changed for this long, ms; the same as on the FaIR page. */
export const SETTLED_AFTER = 1500;

export interface Recording {
	/** The record of the run on screen; null until there is one. */
	record: RecordedRun | null;
	/** Why the run could not be recorded, or empty. */
	error: string;
}

const NOTHING: Recording = { record: null, error: '' };

export class Recorder {
	private readonly state = writable<Recording>(NOTHING);
	private timer: ReturnType<typeof setTimeout> | undefined;
	private sequence = 0;
	private unfollow: (() => void) | undefined;

	constructor(
		private readonly registry: Pick<RunRegistry, 'recordOnce' | 'get' | 'revision'>,
		private readonly restMs = SETTLED_AFTER
	) {}

	/** What to hand to `LineagePanel`. Follows Svelte's store contract. */
	get recording(): Readable<Recording> {
		return this.state;
	}

	/** An input has changed and its result is not there yet: what was waiting to be recorded is not recorded. */
	hold(): void {
		this.sequence += 1;
		clearTimeout(this.timer);
		this.unfollow?.();
		this.unfollow = undefined;
	}

	/**
	 * A new result is on screen. It is recorded after the rest, unless `settle`
	 * or `hold` is called before; a run with the same inputs and results that is
	 * recorded already is used instead. Pass a rest of 0 for a result that no
	 * slider leads to.
	 */
	settle(run: NewRun, restMs = this.restMs): void {
		this.hold();
		const mine = this.sequence;
		const current = () => mine === this.sequence;
		this.state.set(NOTHING);
		this.timer = setTimeout(() => {
			this.registry.recordOnce(run, current).then(
				(record) => {
					if (!current()) return;
					this.state.set({ record, error: '' });
					if (record && !record.stored) this.follow(record.id, current);
				},
				(err: unknown) => {
					if (current()) this.state.set({ record: null, error: err instanceof Error ? err.message : String(err) });
				}
			);
		}, restMs);
	}

	/** A run that waits for the store is written later, or turns out to be there already, under another id. */
	private follow(id: string, current: () => boolean): void {
		this.unfollow = this.registry.revision.subscribe(() => {
			this.registry.get(id).then(
				(record) => {
					if (!current() || !record?.stored) return;
					this.unfollow?.();
					this.unfollow = undefined;
					this.state.set({ record, error: '' });
				},
				// Out of reach still: the revision goes up when that ends.
				() => {}
			);
		});
	}
}
