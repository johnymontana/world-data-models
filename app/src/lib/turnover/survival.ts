// How long equipment lasts: the share still in use at each age. Pure.
//
// A Weibull curve, as is usual for cars and other durable goods (Oguchi and
// Fuse 2015; Held et al. 2021, doi:10.1186/s12544-020-00464-0, equation 2):
//
//   φ(a) = exp(−(a/λ)^k),   mean = λ·Γ(1 + 1/k),   variance = λ²·(Γ(1 + 2/k) − Γ(1 + 1/k)²)
//
// k = 1 is exponential survival, where the same share retires at every age. As
// the spread goes to zero the curve becomes a step: everything lasts equally long.

/** Lanczos coefficients, g = 7, n = 9. */
const LANCZOS = [
	0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
];

/** ln Γ(x) for x ≥ 0.5, by Lanczos's approximation. */
export function logGamma(x: number): number {
	const z = x - 1;
	const t = z + 7.5;
	let sum = LANCZOS[0]!;
	for (let i = 1; i < LANCZOS.length; i += 1) sum += LANCZOS[i]! / (z + i);
	return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

export interface Weibull {
	shape: number;
	/** Years. */
	scale: number;
}

/** Share surviving to `age`: what SciPy calls `weibull_min.sf(age, shape, scale=scale)`. */
export const weibullSurvival = (age: number, { shape, scale }: Weibull): number => (age <= 0 ? 1 : Math.exp(-((age / scale) ** shape)));

/** Standard deviation over mean. It falls steadily as the shape grows, and is 1 at shape 1. */
const relativeSpread = (shape: number): number => Math.sqrt(Math.expm1(logGamma(1 + 2 / shape) - 2 * logGamma(1 + 1 / shape)));

/** The curve with a given mean and standard deviation, 0 < spread ≤ mean. */
export function weibullFrom(mean: number, spread: number): Weibull {
	if (!(mean > 0 && spread > 0 && spread <= mean)) throw new Error('the spread must be above zero and no more than the mean lifetime');
	// Exactly 1, so that the exponential case is exact.
	if (spread === mean) return { shape: 1, scale: mean };
	let low = 1;
	// The relative spread is below 1.3 / shape, so this is beyond the answer.
	let high = 2 + (1.3 * mean) / spread;
	for (let i = 0; i < 200 && high - low > 1e-15 * high; i += 1) {
		const middle = (low + high) / 2;
		if (relativeSpread(middle) > spread / mean) low = middle;
		else high = middle;
	}
	const shape = (low + high) / 2;
	return { shape, scale: mean / Math.exp(logGamma(1 + 1 / shape)) };
}

/** Survival to a whole age, for a mean lifetime and its standard deviation in years. φ(0) = 1. */
export function survivalCurve(mean: number, spread: number): (age: number) => number {
	if (!(mean > 0)) throw new Error('the mean lifetime must be above zero');
	// No spread: in use until it is `mean` years old, and gone then.
	if (spread === 0) return (age) => (age < mean ? 1 : 0);
	const curve = weibullFrom(mean, spread);
	return (age) => weibullSurvival(age, curve);
}
