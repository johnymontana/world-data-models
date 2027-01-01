// The parts of total forcing, and how the breakdown groups them.

import { seriesColour } from '../charts/palette';
import type { SeriesId } from '../models/fair';

const HALOGENATED = [
	...['CFC-11', 'CFC-12', 'CFC-113', 'CFC-114', 'CFC-115', 'HCFC-22', 'HCFC-141b', 'HCFC-142b', 'CCl4', 'CHCl3', 'CH2Cl2', 'CH3Cl', 'CH3CCl3', 'CH3Br'],
	...['Halon-1211', 'Halon-1301', 'Halon-2402', 'CF4', 'C2F6', 'C3F8', 'c-C4F8', 'C4F10', 'C5F12', 'C6F14', 'C7F16', 'C8F18', 'NF3', 'SF6', 'SO2F2'],
	...['HFC-125', 'HFC-134a', 'HFC-143a', 'HFC-152a', 'HFC-227ea', 'HFC-23', 'HFC-236fa', 'HFC-245fa', 'HFC-32', 'HFC-365mfc', 'HFC-4310mee']
];

export interface Part {
	label: string;
	species: string[];
}

/** Every species that exerts forcing is in exactly one part. Contrails are not among this calibration's species. */
export const COMPONENTS: Part[] = [
	{ label: 'CO₂', species: ['CO2'] },
	{ label: 'CH₄', species: ['CH4'] },
	{ label: 'N₂O', species: ['N2O'] },
	{ label: 'Halogenated gases', species: HALOGENATED },
	{ label: 'Ozone', species: ['Ozone'] },
	{ label: 'Stratospheric water vapour', species: ['Stratospheric water vapour'] },
	{ label: 'Aerosol–radiation', species: ['Aerosol-radiation interactions'] },
	{ label: 'Aerosol–cloud', species: ['Aerosol-cloud interactions'] },
	{ label: 'Land use (albedo)', species: ['Land use'] },
	{ label: 'Black carbon on snow', species: ['Light absorbing particles on snow and ice'] },
	{ label: 'Solar', species: ['Solar'] },
	{ label: 'Volcanic', species: ['Volcanic'] }
];

const speciesOf = (...labels: string[]) => COMPONENTS.filter((c) => labels.includes(c.label)).flatMap((c) => c.species);

/** Eight groups for the stack, in stacking and colour order. */
export const GROUPS: (Part & { colour: string })[] = [
	{ label: 'CO₂', species: speciesOf('CO₂') },
	{ label: 'CH₄', species: speciesOf('CH₄') },
	{ label: 'N₂O', species: speciesOf('N₂O') },
	{ label: 'Halogenated gases', species: speciesOf('Halogenated gases') },
	{ label: 'Ozone and stratospheric water vapour', species: speciesOf('Ozone', 'Stratospheric water vapour') },
	{ label: 'Aerosol–radiation', species: speciesOf('Aerosol–radiation') },
	{ label: 'Aerosol–cloud', species: speciesOf('Aerosol–cloud') },
	{ label: 'Land use, black carbon on snow, solar, volcanic', species: speciesOf('Land use (albedo)', 'Black carbon on snow', 'Solar', 'Volcanic') }
].map((g, i) => ({ ...g, colour: seriesColour(i + 1) }));

/** Species the model carries that exert no forcing of their own: they act through the parts above. */
export const WITHOUT_FORCING = ['CO2 FFI', 'CO2 AFOLU', 'Sulfur', 'BC', 'OC', 'NH3', 'NOx', 'VOC', 'CO', 'Equivalent effective stratospheric chlorine'];

export const forcingOf = (part: Part): SeriesId => `speciesForcing:${part.species.join('+')}`;

/** All parts added up member by member: it must equal the model's total. */
export const SUM_OF_PARTS: SeriesId = forcingOf({ label: 'Sum', species: COMPONENTS.flatMap((c) => c.species) });

/** Largest difference allowed between the two, W m⁻². The test and the page use it. */
export const SUM_TOLERANCE = 1e-9;

export const FORCING_OUTPUTS: SeriesId[] = [...new Set([...COMPONENTS.map(forcingOf), ...GROUPS.map(forcingOf), 'forcing' as const, SUM_OF_PARTS])];
