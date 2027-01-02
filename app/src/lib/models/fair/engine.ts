// FaIR as the app uses it: the verified scenario pack plus the WebAssembly
// module, answering requests with ensemble statistics. Runs in the worker
// (worker.ts) and, in tests, under Node. Nothing here touches the page.

import { instantiate, type Ensemble, type RunOptions, type Scenario } from '../../../../../crates/wdm-fair/js/wdm-fair.mjs';
import { parseCsv } from '../../observations/pack';
import type { PackIdentity, VerifiedPack } from '../../packs/verified';
import { percentileBands, percentilesOf, periodMeans } from '../percentiles';
import { applyEdits, concentrationUnit, emissionUnit, type EmissionsView } from './emissions';
import type { EmissionsPath, EmissionsTable, EnsembleSeries, FairInfo, FairInputs, FairRequest, FairRun, ModelIdentity, Period, ScenarioInfo, SeriesId } from './types';

/** The parts of packs/scenarios/manifest.json this module reads. */
export interface ScenarioManifest {
	pack: string;
	model: { calibration: string; emitted_species: string[]; scenarios: string[]; start_year: number; end_year: number };
	files: { path: string; title: string; sha256: string }[];
}

/** Members per call into the module: about 20 ms of work, so a cancellation is seen soon. */
const CHUNK = 64;

/** How a long run stays interruptible: called between chunks; throws to stop. */
export type Checkpoint = () => Promise<void>;

const WHOLE_EARTH = {
	warming: { option: 'temperature', unit: '°C' },
	forcing: { option: 'forcingSum', unit: 'W m⁻²' },
	toaImbalance: { option: 'toaImbalance', unit: 'W m⁻²' },
	oceanHeatContentChange: { option: 'oceanHeatContentChange', unit: 'J' }
} as const;
const PER_SPECIES = ['speciesForcing', 'concentration', 'airborneEmissions', 'airborneFraction'] as const;
type PerSpecies = (typeof PER_SPECIES)[number];

/**
 * In the module's species order. FaIR tracks an airborne burden only for
 * greenhouse gases. Of this pack's calculated entries, EESC (stratospheric
 * chlorine) alone has a concentration without a forcing of its own.
 */
function speciesOutputs(csv: string): Record<PerSpecies, boolean>[] {
	return parseCsv(csv).map((row) => {
		const gas = ['1', '1.0', 'True', 'true'].includes(row.greenhouse_gas!.trim());
		const eesc = row.type === 'eesc';
		return {
			speciesForcing: gas || row.input_mode === 'forcing' || (row.input_mode === 'calculated' && !eesc),
			concentration: gas || eesc,
			airborneEmissions: gas,
			airborneFraction: gas
		};
	});
}

interface Output {
	id: SeriesId;
	unit: string;
	option: (typeof WHOLE_EARTH)[keyof typeof WHOLE_EARTH]['option'] | PerSpecies;
	/** Species to add up; empty for whole-Earth quantities. */
	species: string[];
	/** `[member][year]`, filled chunk by chunk. */
	data: Float64Array<ArrayBuffer>;
}

export class FairEngine {
	private readonly bases = new Map<string, Promise<Scenario>>();

	private constructor(
		private readonly ensemble: Ensemble,
		private readonly available: Record<PerSpecies, boolean>[],
		private readonly pack: VerifiedPack<ScenarioManifest>,
		private readonly history: string,
		private readonly forcing: string,
		private readonly model: ModelIdentity
	) {}

	/** Read the shared pack files and build the ensemble. Scenario files are read when first used. */
	static async load(
		module: BufferSource,
		identity: { crate: string; version: string; sha256: string },
		pack: VerifiedPack<ScenarioManifest>
	): Promise<FairEngine> {
		const [fair, species, calibration, history, forcing] = await Promise.all([
			instantiate(module),
			pack.text('species_configs_properties.csv'),
			pack.text('calibrated_constrained_parameters.csv'),
			pack.text('emissions_historical.csv'),
			pack.text('forcing_solar_volcanic.csv')
		]);
		const model = { ...identity, description: `FaIR 2.3, ${pack.manifest.model.calibration}` };
		return new FairEngine(fair.createEnsemble(species, calibration), speciesOutputs(species), pack, history, forcing, model);
	}

	info(): FairInfo {
		const { model } = this.pack.manifest;
		return {
			scenarios: model.scenarios.map((id) => this.scenarioInfo(id)),
			members: this.ensemble.size,
			emissionYears: { from: model.start_year, to: model.end_year - 1 },
			emittedSpecies: model.emitted_species.map((name) => ({ name, unit: emissionUnit(name) })),
			species: [...this.ensemble.species],
			model: this.model,
			packs: this.packs()
		};
	}

	/** Emissions of some species along a path, as the model would be given them. */
	async emissions({ scenario, edits = [], species }: EmissionsPath & { species: string[] }): Promise<EmissionsTable> {
		const base = await this.base(scenario);
		const view = this.view(base);
		// The edits are applied to a copy in this worker's memory; the base is never changed.
		const copy = { ...view, table: view.table.slice() };
		applyEdits(copy, edits, this.editable());
		const ffi = this.ensemble.speciesIndex('CO2 FFI');
		const afolu = this.ensemble.speciesIndex('CO2 AFOLU');
		const column = (name: string) => {
			const at = this.ensemble.speciesIndex(name);
			const value = (t: number, s: number) => copy.table[t * copy.species.length + s]!;
			return Float64Array.from({ length: copy.years }, (_, t) => (name === 'CO2' ? value(t, ffi) + value(t, afolu) : value(t, at)));
		};
		return {
			years: Float64Array.from({ length: copy.years }, (_, t) => copy.startYear + t),
			series: Object.fromEntries(species.map((name) => [name, column(name)]))
		};
	}

	async run(request: FairRequest, checkpoint: Checkpoint = async () => {}, sliceSize = CHUNK): Promise<FairRun> {
		if (!Number.isSafeInteger(sliceSize) || sliceSize < 1) throw new Error('slice size must be a positive whole number');
		const began = performance.now();
		const inputs = this.inputs(request);
		const percentiles = request.percentiles ?? [5, 17, 50, 83, 95];
		if (!percentiles.every((p) => p >= 0 && p <= 100)) throw new Error('percentiles must be between 0 and 100');
		const info = this.scenarioInfo(inputs.scenario);
		const base = await this.base(inputs.scenario);
		const { start, count } = inputs.members;
		const steps = base.timebounds;
		const outputs = [...new Set([...(request.outputs ?? ['warming' as const]), ...(request.memberSeries ?? [])])].map((id) => this.output(id, count * steps));
		const periods = request.periods ?? [{ from: 2081, to: 2100 }];
		for (const period of inputs.baseline ? [...periods, inputs.baseline] : periods) {
			if (!Number.isInteger(period.from) || !Number.isInteger(period.to)) {
				throw new Error(`a period is in whole years, not ${period.from}–${period.to} of a series from ${base.startYear}`);
			}
			if (!(period.from >= base.startYear && period.to >= period.from && period.to < base.startYear + steps - 1)) {
				throw new Error(`the period ${period.from}–${period.to} is outside ${base.startYear}–${base.startYear + steps - 2}`);
			}
		}

		const perSpecies = [...new Set(outputs.flatMap((o) => o.species))];
		const wants = (option: Output['option']) => outputs.some((o) => o.option === option);
		const options: RunOptions = {
			copy: false,
			stochastic: inputs.internalVariability,
			species: perSpecies,
			temperature: wants('temperature'),
			forcingSum: wants('forcingSum'),
			toaImbalance: wants('toaImbalance'),
			oceanHeatContentChange: wants('oceanHeatContentChange'),
			...Object.fromEntries(PER_SPECIES.map((name) => [name, wants(name)]))
		};
		const ecs = new Float64Array(count);
		const tcr = new Float64Array(count);
		// Keep this state local to the request. Other runs can start at any checkpoint.
		const from = new Float64Array(count);
		let modelMs = 0;

		const scenario = inputs.edits.length > 0 ? this.edited(base, inputs) : base;
		try {
			for (let done = 0; done < count; done += sliceSize) {
				await checkpoint();
				const mark = performance.now();
				const part = this.ensemble.run(scenario, { ...options, members: [start + done, Math.min(sliceSize, count - done)] });
				try {
					// Views into module memory: read them before anything else runs there.
					for (const output of outputs) {
						const source = part[output.option]!;
						const width = output.option === 'temperature' ? part.layers : output.species.length > 0 ? perSpecies.length : 1;
						const columns = output.species.length > 0 ? output.species.map((s) => perSpecies.indexOf(s)) : [0];
						const at = done * steps;
						for (let i = 0; i < part.members * steps; i += 1) {
							let sum = 0;
							for (const c of columns) sum += source[i * width + c]!;
							output.data[at + i] = sum;
						}
					}
					ecs.set(part.ecs, done);
					tcr.set(part.tcr, done);
					from.set(part.nonphysicalFrom, done);
				} finally {
					part.free();
				}
				modelMs += performance.now() - mark;
			}
		} finally {
			if (scenario !== base) scenario.free();
		}

		const mark = performance.now();
		const series: FairRun['series'] = {};
		for (const { id, unit, data } of outputs) {
			await checkpoint();
			if (id === 'warming' && inputs.baseline) {
				const zero = periodMeans(data, count, steps, base.startYear, inputs.baseline.from, inputs.baseline.to);
				for (let i = 0; i < data.length; i += 1) data[i]! -= zero[Math.floor(i / steps)]!;
			}
			const result: EnsembleSeries = {
				id,
				unit,
				percentiles: [...percentiles],
				bands: percentileBands(data, count, steps, percentiles),
				periods: periods.map(({ from, to }) => ({
					from,
					to,
					values: percentilesOf(periodMeans(data, count, steps, base.startYear, from, to), percentiles)
				}))
			};
			if (request.memberSeries?.includes(id)) result.members = data;
			series[id] = result;
		}
		const domain = domainOf(from, !!request.memberSeries?.length);
		const end = performance.now();

		return {
			scenario: info,
			domain,
			inputs,
			model: this.model,
			packs: this.packs(),
			years: Float64Array.from({ length: steps }, (_, t) => base.startYear + t),
			series,
			ecs,
			tcr,
			timing: { totalMs: end - began, modelMs, statisticsMs: end - mark }
		};
	}

	// ---- internals -----------------------------------------------------------

	private inputs(request: FairRequest): FairInputs {
		const { start, count } = request.members ?? { start: 0, count: this.ensemble.size };
		if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1 || start + count > this.ensemble.size) {
			throw new Error(`members ${start}+${count} are not within the ensemble's ${this.ensemble.size}`);
		}
		const baseline: Period | null = request.baseline === undefined ? { from: 1850, to: 1900 } : request.baseline;
		return {
			scenario: request.scenario,
			edits: request.edits ?? [],
			baseline,
			members: { start, count },
			internalVariability: request.internalVariability ?? false
		};
	}

	private output(id: SeriesId, length: number): Output {
		const data = () => new Float64Array(length);
		const whole = Object.hasOwn(WHOLE_EARTH, id) ? WHOLE_EARTH[id as keyof typeof WHOLE_EARTH] : undefined;
		if (whole) return { id, unit: whole.unit, option: whole.option, species: [], data: data() };
		const colon = id.indexOf(':');
		const option = id.slice(0, colon) as PerSpecies;
		const names = id.slice(colon + 1);
		if (colon < 0 || !PER_SPECIES.includes(option)) throw new Error(`unknown output "${id}"`);
		const species = option === 'speciesForcing' ? names.split('+') : [names];
		for (const name of species) {
			const index = this.ensemble.speciesIndex(name);
			if (!this.available[index]![option]) throw new Error(`FaIR has no output "${option}:${name}"`);
		}
		const unit = {
			speciesForcing: 'W m⁻²',
			concentration: concentrationUnit(names),
			airborneEmissions: emissionUnit(names).replace('/yr', ''),
			airborneFraction: '1'
		}[option];
		return { id, unit, option, species, data: data() };
	}

	private base(id: string): Promise<Scenario> {
		this.scenarioInfo(id);
		let scenario = this.bases.get(id);
		if (!scenario) {
			scenario = this.pack
				.text(`emissions_${id}.csv`)
				.then((future) => this.ensemble.createScenario({ emissions: [this.history, future], forcing: this.forcing }));
			this.bases.set(id, scenario);
			// A failed download must not stick.
			scenario.catch(() => this.bases.delete(id));
		}
		return scenario;
	}

	private edited(base: Scenario, inputs: FairInputs): Scenario {
		const copy = base.clone();
		try {
			applyEdits(this.view(copy), inputs.edits, this.editable());
			copy.refresh();
			return copy;
		} catch (err) {
			copy.free();
			throw err;
		}
	}

	private view(scenario: Scenario): EmissionsView {
		return { table: scenario.emissions(), species: this.ensemble.species, startYear: scenario.startYear, years: scenario.timebounds - 1 };
	}

	private editable(): ReadonlySet<string> {
		return new Set(this.pack.manifest.model.emitted_species);
	}

	private scenarioInfo(id: string): ScenarioInfo {
		const { model, files } = this.pack.manifest;
		if (!model.scenarios.includes(id)) throw new Error(`unknown scenario "${id}"`);
		// "SSP2-4.5 emissions, harmonised to 2022"
		const title = files.find((f) => f.path === `emissions_${id}.csv`)?.title ?? id;
		return { id, label: title.split(' emissions')[0]! };
	}

	private packs(): PackIdentity[] {
		return [{ name: this.pack.manifest.pack, sha256: this.pack.sha256 }];
	}
}

/** Keep the module's infinity sentinel out of run records and page data. */
function domainOf(from: Float64Array, includeMembers: boolean): FairRun['domain'] {
	const changes: FairRun['domain']['changes'] = [];
	const memberYears = includeMembers ? Array.from(from, (year) => year === Infinity ? null : year) : undefined;
	// The copy made from the module is ours to sort once the original order is saved.
	let count = 0;
	for (const year of from.sort()) {
		if (year === Infinity) continue;
		if (!Number.isInteger(year)) throw new Error('invalid first year outside the FaIR model range');
		count += 1;
		const previous = changes.at(-1);
		if (previous?.year === year) previous.count = count;
		else changes.push({ year, count });
	}
	return { count, firstYear: changes[0]?.year ?? null, changes, ...(memberYears && { memberYears }) };
}
