// The explorer's state: the pathway being edited, its run, and the runs that
// go with it. One instance per tab, so an edited pathway is still there when
// the visitor comes back from the map.
//
// The current run is published through `session()`; everything else goes to
// the FaIR service directly.

import { asset } from '$app/paths';
import { bandAt, fairService, isAbort, type FairInfo, type FairInputs, type FairRequest, type FairRun, type SeriesId } from '../models/fair';
import { describeFairRun, runRegistry, session, type RecordedRun, type SessionRunOptions, type SessionState } from '../session';
import { loadAssessment, type Assessment } from './ar6';
import { Coalescer } from './coalesce';
import { applyPathway, describePathway, emissionsFromTable, isEdited, pathwayProblem, preset, SPECIES, toEdits, type Emissions, type Pathway } from './pathway';
import { memberPeriodMeans, type MemberSeries } from './statistics';

/** Long term first: pages that read the session's run take the first. */
export const PERIODS = [
	{ from: 2081, to: 2100 },
	{ from: 2021, to: 2040 },
	{ from: 2041, to: 2060 }
];
export const LAST_RUN_YEAR = 2299;

/** The last ten years of the observed emissions history; the same in every scenario. */
export const AEROSOL_PERIOD = { from: 2012, to: 2021 };
const AEROSOLS: SeriesId = 'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions';

const WARMING_RUN = { outputs: ['warming'], memberSeries: ['warming'], periods: PERIODS } satisfies Partial<FairRequest>;

/** An edit is recorded once nothing has changed for this long, ms. */
const SETTLED_AFTER = 1500;

export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The members' warming, if the run holds it. */
export function memberWarming(run: FairRun): MemberSeries | null {
	const data = run.series.warming?.members;
	return data ? { data, members: run.inputs.members.count, steps: run.years.length, startYear: run.years[0]! } : null;
}

/** A request that repeats a run's inputs, to ask for other outputs of the same run. */
export function sameInputs({ scenario, edits, baseline, members, internalVariability }: FairInputs): FairRequest {
	return { scenario, edits, baseline, members, internalVariability };
}

export const median = (run: FairRun) => bandAt(run, 'warming', 50);

class Explorer {
	info = $state.raw<FairInfo | null>(null);
	assessment = $state.raw<Assessment | null>(null);
	assessmentError = $state('');
	pathway = $state.raw<Pathway>(preset(session().current.get().path.scenario));
	/** Each scenario's own emissions, once read. */
	private loaded = $state.raw<ReadonlyMap<string, Emissions>>(new Map());
	/** Why the emissions of the scenario chosen could not be read. */
	baseError = $state('');
	/** The latest run made here, with the pathway it is of. */
	shown = $state.raw<{ run: FairRun; pathway: Pathway } | null>(null);
	/** The unedited scenario, run with the same settings as `shown`. */
	reference = $state.raw<FairRun | null>(null);
	recorded = $state.raw<{ run: FairRun; record: RecordedRun } | null>(null);
	recordError = $state('');
	error = $state('');

	/** True while the numbers on screen are not those of the pathway on screen. */
	readonly stale = $derived(this.shown?.pathway !== this.pathway);
	/** The emissions of the scenario chosen, never another's; null until they have been read. */
	readonly base = $derived(this.loaded.get(this.pathway.scenario) ?? null);
	/** A pathway that is refused has no emissions of its own; `run` says why. */
	readonly edited = $derived(this.base && isEdited(this.pathway) && !pathwayProblem(this.base, this.pathway) ? applyPathway(this.base, this.pathway) : this.base);

	private readonly emissions = new Map<string, Promise<Emissions>>();
	/** Scenarios whose read failed, and that are read again only when chosen again. */
	private readonly unread = new Set<string>();
	private readonly references = new Map<string, FairRun>();
	private readonly queue = new Coalescer<Pathway>((pathway) => this.run(pathway));
	private issued: object | undefined;
	private settling: ReturnType<typeof setTimeout> | undefined;
	private aerosol: Promise<Float64Array> | undefined;

	label(pathway: Pathway): string {
		return describePathway(pathway, this.scenarioLabel(pathway.scenario));
	}

	scenarioLabel(id: string): string {
		return this.info?.scenarios.find((s) => s.id === id)?.label ?? id;
	}

	/** Call while the page is open; returns the way to stop. */
	start(): () => void {
		fairService().info().then(
			(info) => (this.info = info),
			(err: unknown) => (this.error = message(err))
		);
		if (!this.assessment) {
			loadAssessment(new URL(asset('model-packs/ar6-warming/manifest.json'), location.href)).then(
				(assessment) => ((this.assessment = assessment), (this.assessmentError = '')),
				(err: unknown) => (this.assessmentError = message(err))
			);
		}
		return session().current.subscribe((state) => this.follow(state));
	}

	/** Choose a scenario without edits. */
	choose(scenario: string): void {
		this.set(preset(scenario, this.pathway.internalVariability));
	}

	/** Make a pathway current and run it. The controls follow at once, the numbers when the run is done. */
	set(pathway: Pathway): void {
		clearTimeout(this.settling);
		this.pathway = pathway;
		this.error = '';
		this.baseError = '';
		if (this.unread.delete(pathway.scenario)) this.emissions.delete(pathway.scenario);
		void this.readBase(pathway.scenario);
		this.queue.request(pathway);
	}

	/**
	 * The scenario's emissions, read once. A failure stands until `set`, so that
	 * the run, which starts after the editor's read, does not quietly try again
	 * while the editor says they could not be read.
	 */
	baseOf(scenario: string): Promise<Emissions> {
		let base = this.emissions.get(scenario);
		if (!base) {
			base = fairService()
				.emissions({ scenario, species: Object.values(SPECIES) })
				.then(emissionsFromTable);
			this.emissions.set(scenario, base);
			base.then(
				(emissions) => (this.loaded = new Map(this.loaded).set(scenario, emissions)),
				() => this.unread.add(scenario)
			);
		}
		return base;
	}

	/** Each member's mean aerosol forcing over `AEROSOL_PERIOD`, W m⁻². Needs one run per tab. */
	presentAerosolForcing(): Promise<Float64Array> {
		if (!this.aerosol) {
			this.aerosol = fairService()
				.run({ scenario: 'ssp245', outputs: [AEROSOLS], memberSeries: [AEROSOLS], periods: [AEROSOL_PERIOD] })
				.then((run) => {
					const data = run.series[AEROSOLS]!.members!;
					return memberPeriodMeans({ data, members: run.inputs.members.count, steps: run.years.length, startYear: run.years[0]! }, AEROSOL_PERIOD.from, AEROSOL_PERIOD.to);
				});
			this.aerosol.catch(() => (this.aerosol = undefined));
		}
		return this.aerosol;
	}

	/** Record the run on screen, unless the registry has the same run already. */
	async record(): Promise<RecordedRun | null> {
		const shown = this.shown;
		if (!shown) return null;
		if (this.recorded?.run === shown.run) return this.recorded.record;
		clearTimeout(this.settling);
		try {
			const record = await runRegistry().recordOnce(describeFairRun(shown.run));
			if (record && this.shown === shown) this.recorded = { run: shown.run, record };
			this.recordError = '';
			return record;
		} catch (err) {
			this.recordError = message(err);
			return null;
		}
	}

	/** The record is not in the registry any more: the visitor removed it. The run is still on screen, so it is recorded anew. */
	forget(gone: RecordedRun): void {
		if (this.recorded?.record !== gone) return;
		const { run } = this.recorded;
		this.recorded = null;
		// A newer run is recorded when it has settled.
		if (this.shown?.run === run && !this.stale) void this.record();
	}

	/** Keep the run on screen for comparison, in the workspace store. */
	async pin(label: string): Promise<void> {
		const shown = this.shown;
		if (!shown || this.stale) return;
		const record = await this.record();
		if (record) await runRegistry().setPin(record.id, { label, state: shown.pathway });
	}

	// ---- internals -----------------------------------------------------------

	private async readBase(scenario: string): Promise<void> {
		try {
			await this.baseOf(scenario);
		} catch (err) {
			if (this.pathway.scenario === scenario) this.baseError = message(err);
		}
	}

	private async run(pathway: Pathway): Promise<void> {
		try {
			const base = await this.baseOf(pathway.scenario);
			const problem = pathwayProblem(base, pathway);
			if (problem) throw new Error(problem);
			const edits = isEdited(pathway) ? toEdits(base, applyPathway(base, pathway)) : [];
			const path = edits.length > 0 ? { scenario: pathway.scenario, edits } : { scenario: pathway.scenario };
			const options: SessionRunOptions = pathway.internalVariability ? { ...WARMING_RUN, internalVariability: true } : WARMING_RUN;
			this.issued = path;
			const run = await session().select(path, options);
			if (!run) {
				const { status, error } = session().current.get();
				if (status === 'failed') this.error = error ?? 'the run failed';
				return;
			}
			this.error = '';
			this.recordError = '';
			this.shown = { run, pathway };
			const key = `${pathway.scenario} ${pathway.internalVariability}`;
			if (edits.length === 0) this.references.set(key, run);
			this.reference = this.references.get(key) ?? null;
			// A run that has been overtaken already was only a step on the way: do not record it.
			if (pathway === this.pathway) {
				clearTimeout(this.settling);
				if (edits.length === 0) void this.record();
				else this.settling = setTimeout(() => void this.record(), SETTLED_AFTER);
			}
			if (!this.reference) void this.runReference(key, run);
		} catch (err) {
			if (!isAbort(err)) this.error = message(err);
		}
	}

	/** For an edited run opened before its scenario was ever run, such as a pinned one. */
	private async runReference(key: string, of: FairRun): Promise<void> {
		try {
			const run = await fairService().run({ ...sameInputs(of.inputs), edits: [], ...WARMING_RUN }, { supersede: 'fair-explorer:reference' });
			this.references.set(key, run);
			if (this.shown?.run === of) this.reference = run;
		} catch (err) {
			if (!isAbort(err)) this.error = message(err);
		}
	}

	/** Another page, or the console, may have chosen a path: show that one, with the outputs this page needs. */
	private follow(state: SessionState): void {
		if (state.path === this.issued) return;
		if (state.status === 'idle') this.set(this.pathway);
		// Edits made elsewhere cannot be shown in these controls: its scenario is.
		else if (state.status === 'ready' || state.status === 'failed') this.set(preset(state.path.scenario, state.run?.inputs.internalVariability));
	}
}

let instance: Explorer | undefined;
export const explorer = (): Explorer => (instance ??= new Explorer());
export type { Explorer };

/**
 * Further outputs of the run on screen, for one view. Runs again whenever the
 * run changes, and gives way while a new one is being made. Call it while a
 * component is being created.
 */
export function companion(request: Partial<FairRequest>, key: string) {
	const lab = explorer();
	let result = $state.raw<{ of: FairRun; run: FairRun } | null>(null);
	let error = $state('');
	$effect(() => {
		const of = lab.stale ? null : lab.shown?.run;
		if (!of) return;
		const abort = new AbortController();
		fairService()
			.run({ ...sameInputs(of.inputs), ...request }, { signal: abort.signal, supersede: `fair-explorer:${key}` })
			.then(
				(run) => ((result = { of, run }), (error = '')),
				(err: unknown) => {
					if (!isAbort(err)) error = message(err);
				}
			);
		return () => abort.abort();
	});
	return {
		/** The latest result; check `stale` before taking it for the run on screen. */
		get run() {
			return result?.run ?? null;
		},
		get stale() {
			return lab.stale || result?.of !== lab.shown?.run;
		},
		get error() {
			return error;
		}
	};
}
