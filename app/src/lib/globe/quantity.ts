// The two quantities the map shows and how each is written: what it is called,
// its unit, how many digits, which colours, and how far down it can go.

import { PRECIPITATION_RAMP, PRECIPITATION_SPREAD_RAMP, SPREAD_RAMP, WARMING_RAMP, type Ramp } from './ramp';

/** CMIP6 names: `tas` is air temperature near the surface, `pr` is precipitation. */
export type Variable = 'tas' | 'pr';
export type Season = 'annual' | 'djf' | 'mam' | 'jja' | 'son';

export interface Quantity {
	variable: Variable;
	/** In the control. */
	label: string;
	/** In the middle of a sentence, for the change at one place. */
	local: string;
	unit: string;
	/** What follows a number: a space and the unit, or the percent sign alone. */
	suffix: string;
	/** The unit spelled for a column name in a file. */
	columnUnit: string;
	digits: number;
	/** Digits of a pattern, per °C of global warming. */
	patternDigits: number;
	/** The lowest value there can be. Rain can fall by 100% and no more, which scaling in proportion does not know. */
	floor: number;
	ramp: Ramp;
	spreadRamp: Ramp;
}

export const QUANTITIES: Record<Variable, Quantity> = {
	tas: {
		variable: 'tas',
		label: 'Temperature',
		local: 'local warming',
		unit: '°C',
		suffix: ' °C',
		columnUnit: 'degC',
		digits: 2,
		patternDigits: 3,
		floor: -Infinity,
		ramp: WARMING_RAMP,
		spreadRamp: SPREAD_RAMP
	},
	pr: {
		variable: 'pr',
		label: 'Precipitation',
		local: 'local precipitation change',
		unit: '%',
		suffix: '%',
		columnUnit: 'percent',
		digits: 1,
		patternDigits: 2,
		floor: -100,
		ramp: PRECIPITATION_RAMP,
		spreadRamp: PRECIPITATION_SPREAD_RAMP
	}
};

/** `name` reads on its own; `during` follows a noun. December belongs to the year it ends; see the builder. */
export const SEASONS: Record<Season, { name: string; during: string }> = {
	annual: { name: 'Whole year', during: 'annual mean' },
	djf: { name: 'December–February', during: 'December–February' },
	mam: { name: 'March–May', during: 'March–May' },
	jja: { name: 'June–August', during: 'June–August' },
	son: { name: 'September–November', during: 'September–November' }
};
