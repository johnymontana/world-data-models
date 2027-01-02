// Chart colours, by role. The values are the `--series-*` tokens in
// ../styles/app.css, so charts follow the theme without redrawing.
//
// ../styles/tokens.test.ts checks adjacent pairs in this order under simulated
// colour blindness. Always provide labels and a table too. Keep the colour
// assigned to each series even when a filter hides its neighbours. Past
// eight, fold the rest into "Other".

const SERIES = 8;

/** The nth categorical colour, from 1. */
export function seriesColour(n: number): string {
	if (!Number.isInteger(n) || n < 1 || n > SERIES) throw new Error(`there are ${SERIES} series colours; fold the rest into "Other"`);
	return `var(--series-${n})`;
}

/** Assessed or observed values shown beside a model's. */
export const REFERENCE = 'var(--series-reference)';
