export interface Estimate {
	value: number;
	se: number;
	/** Pointwise 95% normal interval for a fixed choice of break year. */
	low: number;
	high: number;
}

interface Annual {
	year: number;
	value: number;
	complete?: boolean;
}

function dot(a: number[], b: number[]) {
	return a.reduce((sum, x, i) => sum + x * b[i]!, 0);
}

function mean(a: number[]) {
	return a.reduce((sum, x) => sum + x, 0) / a.length;
}

/**
 * Each coefficient or contrast is a weighted sum of observations. Its lag-one
 * Newey–West variance is the sum of squared weighted residuals plus the
 * adjacent products (two directions, each with Bartlett weight 1/2), times
 * the small-sample correction. https://doi.org/10.2307/1913610
 */
function estimate(value: number, weights: number[], residuals: number[], k: number): Estimate {
	const n = residuals.length;
	const scores = weights.map((w, i) => w * residuals[i]!);
	let variance = dot(scores, scores);
	for (let i = 1; i < n; i++) variance += scores[i]! * scores[i - 1]!;
	const se = Math.sqrt(variance * n / (n - k));
	const margin = 1.959963984540054 * se;
	if (!Number.isFinite(value) || !Number.isFinite(margin)) throw new Error('Trend calculation out of range');
	return { value, se, low: value - margin, high: value + margin };
}

/**
 * Fit a straight line and a continuous two-slope line by ordinary least
 * squares. The intercept is the fitted temperature in the first year.
 * Slopes and slope change are in degrees per decade.
 */
export function fitTrends(rows: readonly Annual[], breakpoint: number) {
	const n = rows.length;
	if (n < 4) throw new Error('A trend with a break needs at least four years');
	const first = rows[0]!.year;
	for (const [i, row] of rows.entries()) {
		if (!Number.isSafeInteger(row.year) || row.year !== first + i || row.complete === false || !Number.isFinite(row.value)) {
			throw new Error('Trends need consecutive, complete years with finite temperatures');
		}
	}
	if (!Number.isInteger(breakpoint) || breakpoint <= first || breakpoint >= rows[n - 1]!.year) {
		throw new Error('Choose a break year inside the series');
	}

	const y = rows.map((r) => r.value);
	const time = rows.map((r) => (r.year - first) / 10);
	const hinge = rows.map((r) => Math.max(0, r.year - breakpoint) / 10);
	const tBar = mean(time);
	const hBar = mean(hinge);
	const t = time.map((x) => x - tBar);
	const tt = dot(t, t);
	const slopeWeights = t.map((x) => x / tt);
	const constant = slopeWeights.map((w) => 1 / n - tBar * w);
	const b = dot(slopeWeights, y);
	const a = mean(y) - tBar * b;
	const fitted = time.map((x) => a + b * x);
	const residuals = y.map((v, i) => v - fitted[i]!);
	const single = {
		intercept: estimate(a, constant, residuals, 2),
		slope: estimate(b, slopeWeights, residuals, 2),
		fitted
	};

	// Remove the straight-line part of the hinge. The remaining column is
	// orthogonal to both previous columns, so its slope is the change.
	const projection = dot(slopeWeights, hinge);
	const h = hinge.map((x, i) => x - hBar - projection * t[i]!);
	const hh = dot(h, h);
	const changeWeights = h.map((x) => x / hh);
	const beforeWeights = slopeWeights.map((w, i) => w - projection * changeWeights[i]!);
	const splitConstant = beforeWeights.map((w, i) => 1 / n - tBar * w - hBar * changeWeights[i]!);
	// Work on the residuals too, to avoid cancellation when y is nearly linear.
	const e = dot(changeWeights, residuals);
	const d = b - projection * e;
	const c = a - (hBar - projection * tBar) * e;
	const splitFitted = time.map((x, i) => c + d * x + e * hinge[i]!);
	const splitResiduals = y.map((v, i) => v - splitFitted[i]!);
	const before = estimate(d, beforeWeights, splitResiduals, 3);
	const split = { intercept: estimate(c, splitConstant, splitResiduals, 3), slope: before, fitted: splitFitted };
	// Add the weights before computing uncertainty to retain the covariance.
	const afterWeights = beforeWeights.map((w, i) => w + changeWeights[i]!);
	const after = estimate(d + e, afterWeights, splitResiduals, 3);
	const change = estimate(e, changeWeights, splitResiduals, 3);
	return { single, split, before, after, change };
}
