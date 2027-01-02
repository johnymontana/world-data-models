// The colour ramps for change: diverging, centred on zero.
//
// Temperature is ColorBrewer's 11-class RdBu, cold to warm, and precipitation
// its 11-class BrBG, brown for drier and green for wetter (Cynthia Brewer and
// Mark Harrower, colorbrewer2.org, Apache-2.0). ColorBrewer lists both as
// colour-blind safe, and their neutral middle marks "no change". The same stops
// make the shader's lookup texture and the legend's CSS gradient, so the legend
// is the ramp and not a copy of it.

export const TEMPERATURE_CHANGE = [
	'#053061',
	'#2166ac',
	'#4393c3',
	'#92c5de',
	'#d1e5f0',
	'#f7f7f7',
	'#fddbc7',
	'#f4a582',
	'#d6604d',
	'#b2182b',
	'#67001f'
] as const;

export const PRECIPITATION_CHANGE = [
	'#543005',
	'#8c510a',
	'#bf812d',
	'#dfc27d',
	'#f6e8c3',
	'#f5f5f5',
	'#c7eae5',
	'#80cdc1',
	'#35978f',
	'#01665e',
	'#003c30'
] as const;

/** ColorBrewer's 9-class Purples with a darker second stop so that neighbours stay apart under simulated colour blindness. */
export const SPREAD = ['#fcfbfd', '#eceaf2', '#dadaeb', '#bcbddc', '#9e9ac8', '#807dba', '#6a51a3', '#54278f', '#3f007d'] as const;

export interface Ramp {
	stops: readonly string[];
	/** Values at the two ends. Fixed, so that two pictures compare. */
	domain: readonly [number, number];
	/** Labelled values, in order; each label sits where the ramp has that value. */
	ticks: readonly number[];
}

/** Local temperature change, °C. */
export const WARMING_RAMP: Ramp = { stops: TEMPERATURE_CHANGE, domain: [-10, 10], ticks: [-10, -5, 0, 5, 10] };
/** Standard deviation between models, °C. */
export const SPREAD_RAMP: Ramp = { stops: SPREAD, domain: [0, 3], ticks: [0, 1, 2, 3] };
/** Local precipitation change, %. */
export const PRECIPITATION_RAMP: Ramp = { stops: PRECIPITATION_CHANGE, domain: [-60, 60], ticks: [-60, -30, 0, 30, 60] };
/** Standard deviation between models of precipitation change, %. */
export const PRECIPITATION_SPREAD_RAMP: Ramp = { stops: SPREAD, domain: [0, 60], ticks: [0, 20, 40, 60] };

/** Where a value sits along the ramp, in percent from its left end. */
export const rampPosition = ({ domain: [low, high] }: Ramp, value: number): number => (Math.min(Math.max((value - low) / (high - low), 0), 1)) * 100;

export type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

/** The ramp's colour at `t` in 0..1, interpolated between stops in sRGB as CSS gradients are. */
export function rampColour(stops: readonly string[], t: number): Rgb {
	const at = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
	const lower = Math.min(Math.floor(at), stops.length - 2);
	const a = rgb(stops[lower]!);
	const b = rgb(stops[lower + 1]!);
	return a.map((channel, k) => Math.round(channel + (b[k]! - channel) * (at - lower))) as Rgb;
}

/** RGBA texels for a `size` by 1 lookup texture; texel centres span the ramp end to end. */
export function rampTexels(stops: readonly string[], size = 256): Uint8Array {
	const texels = new Uint8Array(size * 4);
	for (let i = 0; i < size; i += 1) {
		texels.set([...rampColour(stops, i / (size - 1)), 255], i * 4);
	}
	return texels;
}

export const rampCss = (stops: readonly string[]) => `linear-gradient(to right, ${stops.join(', ')})`;
