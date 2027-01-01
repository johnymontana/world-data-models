// Chart colours, by role. The values are the `--series-*` tokens in
// ../styles/app.css, so charts follow the theme without redrawing.
//
// The eight hues stay apart for the common forms of colour blindness when they
// are used in this order next to each other (stacks, lines). Give a colour to
// a thing, not to a rank: a filter that hides one series must not recolour the
// rest. Past eight, fold the rest into "Other".

const SERIES = 8;

/** The nth categorical colour, from 1. */
export function seriesColour(n: number): string {
	if (!Number.isInteger(n) || n < 1 || n > SERIES) throw new Error(`there are ${SERIES} series colours; fold the rest into "Other"`);
	return `var(--series-${n})`;
}

/** Assessed or observed values shown beside a model's. */
export const REFERENCE = 'var(--series-reference)';
