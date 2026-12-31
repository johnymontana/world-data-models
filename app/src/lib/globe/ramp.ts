// The colour ramp for temperature change: diverging, centred on zero.
//
// ColorBrewer's 11-class RdBu, cold to warm (Cynthia Brewer and Mark Harrower,
// colorbrewer2.org, Apache-2.0). It is colour-blind safe, and its neutral
// middle marks "no change". The same stops make the shader's lookup texture and
// the legend's CSS gradient, so the legend is the ramp and not a copy of it.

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
