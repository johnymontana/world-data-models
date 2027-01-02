import type { PackIdentity } from '../../packs/verified';
import type { NewRun } from '../../session/run-registry';
import type { SdRun } from './service';
import type { SystemGraph } from './types';

/** Describe the computed values, including the constants actually used by the worker. */
export function describeWorld3Run(
	module: { crate: string; version: string; sha256: string },
	pack: PackIdentity,
	{ model, variables }: SystemGraph,
	{ names, values }: SdRun
): NewRun {
	if (model.key !== 'world3' || pack.name !== 'systems-world3' || module.crate !== 'wdm-sd') {
		throw new Error('Expected the World3 graph, pack and model module');
	}
	const lastRow = (model.stop - model.start) / model.step;
	if (values.length !== (lastRow + 1) * names.length) throw new Error('Incomplete World3 run');
	function at(name: string, row: number) {
		const index = names.indexOf(name);
		const value = values[names.length * row + index];
		if (index < 0 || value === undefined || !Number.isFinite(value)) throw new Error(`Missing World3 output ${name}`);
		return value;
	}
	const levers = Object.fromEntries(variables.filter((v) => v.lever).map(({ name }) => [name, at(name, 0)]));
	return {
		model: { crate: module.crate, version: module.version, sha256: module.sha256, name: model.key },
		scenario: null,
		inputs: { model: model.key, version: model.version, levers },
		packs: [pack],
		summary: ['pop', 'nrfr', 'iopc', 'fpc', 'ppolx'].map((name) => {
			const v = variables.find((v) => v.name === name);
			if (!v) throw new Error(`Missing World3 variable ${name}`);
			return { name: `${v.label} in ${model.stop}`, unit: v.unit, value: at(name, lastRow) };
		})
	};
}
