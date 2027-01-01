// The record of what was run, in the `workspace` store. This module holds all
// the Cypher for it.
//
//   (:Run)-[:USED_MODEL]->(:ModelVersion)     crate, version, module checksum
//   (:Run)-[:USED_PACK]->(:PackVersion)       pack name, manifest checksum
//   (:Run)-[:OF_SCENARIO]->(:ScenarioRef)     key shared with `knowledge`
//   (:Run)-[:PRODUCED]->(:RunResult)          one per summary number
//
// A run can be pinned, to keep it at hand: `pinned_at`, `pin_label` and
// `pin_state` on the `Run`.
//
// Every node has a unique `key`, so writing a record twice changes nothing.
// A run that cannot be stored now, because another tab owns the workspace or
// its worker is being replaced, waits in memory and is written when the store
// is ready; it is lost if this tab closes first. If the store is ready and the
// write still fails (a full disk), it is retried, less and less often.

import { sha256Hex, type PackIdentity } from '../packs/verified';
import { RuntimeError, type ConstellationState, type Params, type QueryResult } from '../runtime';
import { writable, type Readable } from './store';

const STORE = 'workspace';

/** Wait before the first retry on a ready store, ms. It doubles after every failed round, up to the last. */
const RETRY_FIRST = 1000;
const RETRY_LAST = 60_000;

/** The part of `Constellation` the registry uses. */
export interface RegistryRuntime {
	query(store: string, cypher: string, params?: Params): Promise<QueryResult>;
	execute(store: string, cypher: string, params?: Params): Promise<unknown>;
	subscribe(listener: (state: ConstellationState) => void): () => void;
}

export interface RunSummary {
	/** Unique within the run, for example `warming 2081-2100 p50`. */
	name: string;
	value: number;
	unit: string;
}

export interface NewRun {
	/** What ran, without its free-text description. */
	model: { crate: string; version: string; sha256: string };
	/** Key and name of the base scenario; null for a model that takes none. */
	scenario: { id: string; label: string } | null;
	/** Everything else that decided the numbers, as JSON: edits, baseline, members, parameters. */
	inputs: object;
	packs: PackIdentity[];
	summary: RunSummary[];
}

/** Why a run is kept at hand, in the visitor's words, and what a page needs to open it again. */
export interface Pin {
	label: string;
	/** ISO 8601, UTC. */
	pinnedAt: string;
	/** The page's own: stored as JSON, never read by the registry. */
	state: unknown;
}

export interface RecordedRun extends NewRun {
	id: string;
	/** ISO 8601, UTC. */
	recordedAt: string;
	/** SHA-256 over model, scenario, inputs and packs. Equal hashes mean equal numbers. */
	inputsHash: string;
	/** False while the run waits for the workspace store. */
	stored: boolean;
	/** Null unless the run is pinned. */
	pin: Pin | null;
}

export interface RunList {
	/** Newest first. Runs still waiting to be stored are included. */
	runs: RecordedRun[];
	/** False if the store could not be read: `runs` then holds only this tab's waiting runs. */
	available: boolean;
	/** Why not, in words for the UI. */
	reason: string;
}

/** JSON with sorted keys, so equal inputs have equal text. */
export function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v
	);
}

export const inputsHash = ({ model, scenario, inputs, packs }: Omit<NewRun, 'summary'>): Promise<string> =>
	sha256Hex(
		canonicalJson({
			model: { crate: model.crate, version: model.version, sha256: model.sha256 },
			scenario: scenario?.id ?? null,
			inputs,
			packs: packs.map(({ name, sha256 }) => ({ name, sha256 })).sort((a, b) => (a.name < b.name ? -1 : 1))
		})
	);

const SCHEMA = ['Run', 'ModelVersion', 'PackVersion', 'ScenarioRef', 'RunResult'].map(
	(label) => `CREATE CONSTRAINT IF NOT EXISTS FOR (n:${label}) REQUIRE n.key IS UNIQUE`
);

// FOREACH rather than UNWIND: an empty list must not end the statement early.
const RECORD = `
MERGE (r:Run {key: $run.key}) SET r = $run
MERGE (m:ModelVersion {key: $model.key}) SET m = $model
MERGE (r)-[:USED_MODEL]->(m)
FOREACH (s IN $scenarios | MERGE (n:ScenarioRef {key: s.key}) ON CREATE SET n.name = s.name MERGE (r)-[:OF_SCENARIO]->(n))
FOREACH (p IN $packs | MERGE (n:PackVersion {key: p.key}) SET n = p MERGE (r)-[:USED_PACK]->(n))
FOREACH (v IN $summary | MERGE (n:RunResult {key: v.key}) SET n = v MERGE (r)-[:PRODUCED]->(n))`;

const READ = (where: string) => `
MATCH (r:Run)-[:USED_MODEL]->(m:ModelVersion) ${where}
OPTIONAL MATCH (r)-[:OF_SCENARIO]->(s:ScenarioRef)
WITH r, m, s ORDER BY r.recorded_at DESC, r.key LIMIT $limit
RETURN r.key AS id, r.recorded_at AS recordedAt, r.inputs_hash AS inputsHash, r.inputs AS inputs,
  r.pinned_at AS pinnedAt, r.pin_label AS pinLabel, r.pin_state AS pinState,
  m.crate AS crate, m.version AS version, m.sha256 AS moduleSha256, s.key AS scenario, r.scenario_label AS scenarioLabel,
  [(r)-[:USED_PACK]->(p:PackVersion) | {name: p.name, sha256: p.sha256}] AS packs,
  [(r)-[:PRODUCED]->(v:RunResult) | {position: v.position, name: v.name, value: v.value, unit: v.unit}] AS summary
ORDER BY recordedAt DESC, id`;

const PIN = `MATCH (r:Run {key: $id}) SET r.pinned_at = $pinned_at, r.pin_label = $pin_label, r.pin_state = $pin_state`;

export class RunRegistry {
	private readonly waiting = new Map<string, RecordedRun>();
	private readonly changes = writable(0);
	private schema: Promise<void> | undefined;
	/** Ends the one pending wait for another attempt, if there is one. */
	private stopWatching: (() => void) | undefined;
	private retryDelay = RETRY_FIRST;
	private flushing = false;

	/** `open` opens the workspace store through the coordinator; it may resolve while another tab owns it. */
	constructor(
		private readonly runtime: RegistryRuntime,
		private readonly open: () => Promise<unknown>
	) {}

	/** A counter that goes up when this tab records or stores a run: a cue to call `list` again. */
	get revision(): Readable<number> {
		return this.changes;
	}

	/**
	 * Record a run. Resolves once it is stored, or with `stored: false` once it
	 * is clear that it has to wait. Call it when a run is settled, not on every
	 * step of a slider.
	 */
	async record(run: NewRun): Promise<RecordedRun> {
		const record: RecordedRun = { ...run, id: crypto.randomUUID(), recordedAt: new Date().toISOString(), inputsHash: await inputsHash(run), stored: false, pin: null };
		return this.store(record);
	}

	/** Recorded runs, newest first (at most `limit`, 50 by default). */
	async list(filter: { limit?: number; scenario?: string; crate?: string; inputsHash?: string; pinned?: boolean } = {}): Promise<RunList> {
		const { limit = 50, scenario = null, crate = null, inputsHash: hash = null, pinned = false } = filter;
		const mine = [...this.waiting.values()].filter(
			(r) => (!scenario || r.scenario?.id === scenario) && (!crate || r.model.crate === crate) && (!hash || r.inputsHash === hash) && (!pinned || r.pin)
		);
		const merge = (stored: RecordedRun[]) => {
			const known = new Set(stored.map((r) => r.id));
			const all = [...mine.filter((r) => !known.has(r.id)), ...stored];
			return all.sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0)).slice(0, limit);
		};
		try {
			await this.open();
			const where = `WHERE ($scenario IS NULL OR EXISTS { (r)-[:OF_SCENARIO]->(:ScenarioRef {key: $scenario}) })
				AND ($crate IS NULL OR m.crate = $crate) AND ($hash IS NULL OR r.inputs_hash = $hash)
				AND ($pinned = false OR r.pinned_at IS NOT NULL)`;
			const { rows } = await this.runtime.query(STORE, READ(where), { limit, scenario, crate, hash, pinned });
			return { runs: merge(rows.map(fromRow)), available: true, reason: '' };
		} catch (err) {
			if (!canWait(err)) throw err;
			return { runs: merge([]), available: false, reason: (err as Error).message };
		}
	}

	/** One run by id, or null. Rejects if the store cannot be read. */
	async get(id: string): Promise<RecordedRun | null> {
		const waiting = this.waiting.get(id);
		if (waiting) return waiting;
		await this.open();
		const { rows } = await this.runtime.query(STORE, READ('WHERE r.key = $id'), { id, limit: 1 });
		return rows[0] ? fromRow(rows[0]) : null;
	}

	/** Pin a recorded run, or change its pin; null takes the pin off. The run itself stays. Rejects if the run is stored and the store cannot be written. */
	async setPin(id: string, pin: { label: string; state?: unknown } | null): Promise<void> {
		const next: Pin | null = pin && { label: pin.label, state: pin.state ?? null, pinnedAt: new Date().toISOString() };
		const waiting = this.waiting.get(id);
		if (waiting) {
			// A new object: a write of the old one that is under way notices, and writes again.
			this.waiting.set(id, { ...waiting, pin: next });
		} else {
			await this.open();
			await this.runtime.execute(STORE, PIN, { id, ...pinParams(next) });
		}
		this.changed();
	}

	// ---- internals -----------------------------------------------------------

	private async store(record: RecordedRun): Promise<RecordedRun> {
		try {
			await this.open();
			await this.prepare();
			await this.runtime.execute(STORE, RECORD, toParams(record));
		} catch (err) {
			// The engine refused the statement: waiting would not help.
			if (!canWait(err)) {
				this.waiting.delete(record.id);
				throw err;
			}
			const known = this.waiting.has(record.id);
			// Unless it was pinned meanwhile.
			if (!known) this.waiting.set(record.id, record);
			this.watch();
			if (!known) this.changed();
			return record;
		}
		const latest = this.waiting.get(record.id);
		if (latest && latest !== record) return this.store(latest);
		this.waiting.delete(record.id);
		this.retryDelay = RETRY_FIRST;
		this.changed();
		return { ...record, stored: true };
	}

	/**
	 * Write the waiting runs the next time the store becomes ready. If it is
	 * ready already, and it is the write that failed, also try again after a
	 * delay. However many runs wait, there is one watch and at most one timer.
	 */
	private watch(): void {
		// A flush under way calls this itself when it ends.
		if (this.stopWatching || this.flushing) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const retry = () => {
			this.stopWatching?.();
			this.stopWatching = undefined;
			void this.flush();
		};
		// The first call comes at once, with the present state. Starting from true, it never retries.
		let wasReady = true;
		const unsubscribe = this.runtime.subscribe((state) => {
			const ready = state.stores.find((s) => s.name === STORE)?.status === 'ready';
			const became = ready && !wasReady;
			wasReady = ready;
			if (became) retry();
		});
		if (wasReady) {
			timer = setTimeout(retry, this.retryDelay);
			this.retryDelay = Math.min(this.retryDelay * 2, RETRY_LAST);
		}
		this.stopWatching = () => {
			unsubscribe();
			clearTimeout(timer);
		};
	}

	private async flush(): Promise<void> {
		this.flushing = true;
		for (const record of [...this.waiting.values()]) await this.store(record).catch((err: unknown) => console.error('run registry:', err));
		this.flushing = false;
		if (this.waiting.size > 0) this.watch();
	}

	private prepare(): Promise<void> {
		this.schema ??= (async () => {
			for (const statement of SCHEMA) await this.runtime.execute(STORE, statement);
		})();
		this.schema.catch(() => (this.schema = undefined));
		return this.schema;
	}

	private changed(): void {
		this.changes.set(this.changes.get() + 1);
	}
}

/** True if the store is out of reach for now, as opposed to refusing the statement. */
const canWait = (err: unknown): boolean => err instanceof RuntimeError && err.kind !== 'engine' && err.kind !== 'read-only';

const pinParams = (pin: Pin | null) => ({
	pinned_at: pin?.pinnedAt ?? null,
	pin_label: pin?.label ?? null,
	pin_state: pin ? JSON.stringify(pin.state) : null
});

function toParams(r: RecordedRun): Params {
	const { crate, version, sha256 } = r.model;
	return {
		run: { key: r.id, recorded_at: r.recordedAt, inputs_hash: r.inputsHash, inputs: canonicalJson(r.inputs), scenario_label: r.scenario?.label ?? null, ...pinParams(r.pin) },
		model: { key: `${crate}@${version}:${sha256}`, crate, version, sha256 },
		scenarios: r.scenario ? [{ key: r.scenario.id, name: r.scenario.label }] : [],
		packs: r.packs.map((p) => ({ key: `${p.name}:${p.sha256}`, name: p.name, sha256: p.sha256 })),
		summary: r.summary.map((v, position) => ({ key: `${r.id}:${v.name}`, position, name: v.name, value: v.value, unit: v.unit }))
	};
}

function fromRow(row: Record<string, unknown>): RecordedRun {
	const text = (name: string) => row[name] as string;
	const summary = (row.summary as (RunSummary & { position: number })[]).sort((a, b) => a.position - b.position);
	return {
		id: text('id'),
		recordedAt: text('recordedAt'),
		inputsHash: text('inputsHash'),
		model: { crate: text('crate'), version: text('version'), sha256: text('moduleSha256') },
		scenario: row.scenario ? { id: text('scenario'), label: text('scenarioLabel') } : null,
		inputs: JSON.parse(text('inputs')) as object,
		packs: row.packs as PackIdentity[],
		summary: summary.map(({ name, value, unit }) => ({ name, value, unit })),
		stored: true,
		pin: row.pinnedAt ? { label: text('pinLabel'), pinnedAt: text('pinnedAt'), state: JSON.parse(text('pinState')) as unknown } : null
	};
}
