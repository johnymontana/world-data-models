import { headlineDatasets, INDICATORS, type Indicator } from '../observations/indicators';
import type { Dataset } from '../observations/pack';
import { align, latestYear, spread, valueIn } from '../observations/series';

export const selected = INDICATORS.filter((i) => ['temperature', 'co2', 'sea-level'].includes(i.id));

export function summary(indicator: Indicator, datasets: readonly Dataset[]) {
	// Align before choosing the headline. The anchor can be outside the mean.
	const aligned = align(datasets.filter((d) => d.info.indicator === indicator.id), indicator.alignment);
	const headline = headlineDatasets(indicator, aligned);
	if (!headline.length) return null;
	const year = latestYear(headline);
	if (year === null) return null;
	const latest = spread(headline, (d) => valueIn(d, year));
	if (!latest) return null;
	const anchor = latest.datasets.some((d) => d.method === 'overlap')
		? aligned.find((d) => d.info.id === indicator.alignment?.anchor)
		: undefined;
	return { year, latest, anchor };
}
