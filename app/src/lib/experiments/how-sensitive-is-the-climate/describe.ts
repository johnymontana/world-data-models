// One record for the whole grid. Moving a slider selects an answer that the
// experiment has already calculated, without running either model again.

import { TWO_LAYER_DEFAULTS } from '../../../../../crates/wdm-ebm/js/wdm-ebm.mjs';
import type { EbmModule } from '../../models/ebm/describe';
import type { FairRun } from '../../models/fair/types';
import { INDICATORS } from '../../observations/indicators';
import { parseObservations, type ObservationsManifest } from '../../observations/pack';
import { VerifiedPack } from '../../packs/verified';
import type { NewRun, UsedPack } from '../../session/run-registry';
import { fairFiles } from '../fair-files';
import { AEROSOL, BASELINE, DOUBLING, extent, LATE, readRecord, SENSITIVITY, stops, type ObservedRecord, type Pair } from './fit';

export const FORCING = {
	output: 'forcing',
	aerosols: 'speciesForcing:Aerosol-radiation interactions+Aerosol-cloud interactions',
	percentile: 50
} as const;

/** Read just the mean and the three series used to judge agreement. Keep the hash of this very manifest. */
export async function sensitivityRecord(url: string) {
	const pack = await VerifiedPack.open<ObservationsManifest>(url);
	const datasets = await Promise.all(['temperature-igcc', 'temperature-hadcrut5', 'temperature-era5', 'temperature-jma'].map(async (id) => {
		const info = pack.manifest.files.find((entry) => entry.id === id);
		if (!info) throw new Error(`the observations pack lacks ${id}`);
		return { info, rows: parseObservations(await pack.text(info.path)) };
	}));
	return {
		record: readRecord(datasets),
		observations: { name: 'observations', sha256: pack.sha256, files: datasets.map((d) => d.info.path) }
	};
}

/** Feedback is computed for each sensitivity. Its default value plays no part. */
export function sensitivityInputs(fair: FairRun) {
	const { feedback: _default, ...params } = TWO_LAYER_DEFAULTS;
	const { scenario: _scenario, ...inputs } = fair.inputs;
	const { crate, version, sha256 } = fair.model;
	return {
		run: 'sensitivity',
		forcing: { kind: 'fair', ...FORCING, model: { crate, version, sha256 }, inputs },
		params,
		doublingForcing: DOUBLING,
		sensitivities: stops(SENSITIVITY),
		factors: stops(AEROSOL),
		baseline: BASELINE,
		late: LATE,
		alignment: INDICATORS.find((i) => i.id === 'temperature')!.alignment!
	};
}

/** Both two-layer solutions at every sensitivity enter the comparison with observed decades. */
export function describeSensitivityRun(
	{ crate, version, sha256 }: EbmModule,
	fair: FairRun,
	observations: UsedPack,
	{ record, best, close }: { record: ObservedRecord; best: Pair; close: Pair[] }
): NewRun {
	const [low, high] = extent(close.map((pair) => pair.late));
	const period = `${LATE.from}–${LATE.to} relative to ${BASELINE.from}–${BASELINE.to}`;
	return {
		model: { crate, version, sha256, name: 'two-layer-ebm' },
		scenario: { id: fair.scenario.id, label: fair.scenario.label },
		inputs: sensitivityInputs(fair),
		packs: [...fair.packs.map((pack) => ({ ...pack, files: fairFiles([fair.scenario.id]) })), observations],
		summary: [
			{ name: 'RMS error of the best pair', value: best.error, unit: '°C' },
			{ name: 'sensitivity of the best pair', value: best.ecs, unit: '°C' },
			{ name: 'aerosol factor of the best pair', value: best.factor, unit: '×' },
			{ name: 'RMS spread of the observations', value: record.spread, unit: '°C' },
			{ name: 'pairs close to the record', value: close.length, unit: 'pairs' },
			{ name: `least warming among close pairs, ${period}`, value: low, unit: '°C' },
			{ name: `most warming among close pairs, ${period}`, value: high, unit: '°C' }
		]
	};
}
