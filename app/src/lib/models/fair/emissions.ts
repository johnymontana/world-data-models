// Edits to an emissions table, and the units of the scenario pack.

import type { EmissionsEdit } from './types';

/** The crate's table: `[year * species.length + species]`. */
export interface EmissionsView {
	table: Float64Array;
	species: readonly string[];
	startYear: number;
	years: number;
}

const MEGATONNE = new Set(['CH4', 'N2O', 'Sulfur', 'BC', 'OC', 'NH3', 'NOx', 'VOC', 'CO']);

/** Units of packs/scenarios (see its README): FaIR's own. */
export function emissionUnit(species: string): string {
	if (species === 'CO2' || species.startsWith('CO2 ')) return 'Gt CO2/yr';
	return MEGATONNE.has(species) ? `Mt ${species === 'Sulfur' ? 'SO2' : species === 'NOx' ? 'NO2' : species}/yr` : `kt ${species}/yr`;
}

export function concentrationUnit(species: string): string {
	return species === 'CO2' ? 'ppm' : species === 'CH4' || species === 'N2O' ? 'ppb' : 'ppt';
}

/** Apply edits in place, in order. Checks every edit before changing anything. */
export function applyEdits(view: EmissionsView, edits: readonly EmissionsEdit[], editable: ReadonlySet<string>): void {
	const last = view.startYear + view.years - 1;
	for (const edit of edits) {
		if (!editable.has(edit.species)) {
			const hint = edit.species === 'CO2' ? ': total CO2 is the sum of "CO2 FFI" and "CO2 AFOLU"; edit those' : '';
			throw new Error(`emissions of "${edit.species}" cannot be edited${hint}`);
		}
		const to = edit.kind === 'scale' ? edit.to : edit.from + edit.values.length - 1;
		if (!Number.isInteger(edit.from) || !Number.isInteger(to) || edit.from < view.startYear || to > last || to < edit.from) {
			throw new Error(`${edit.species}: years ${edit.from}–${to} are not a range within ${view.startYear}–${last}`);
		}
		const numbers = edit.kind === 'scale' ? [edit.factor] : edit.values;
		if (!numbers.every(Number.isFinite)) throw new Error(`${edit.species}: an edit holds a value that is not a finite number`);
	}
	for (const edit of edits) {
		const column = view.species.indexOf(edit.species);
		const count = edit.kind === 'scale' ? edit.to - edit.from + 1 : edit.values.length;
		for (let k = 0; k < count; k += 1) {
			const at = (edit.from - view.startYear + k) * view.species.length + column;
			view.table[at] = edit.kind === 'scale' ? view.table[at]! * edit.factor : edit.values[k]!;
		}
	}
}
