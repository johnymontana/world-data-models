// Charts for pages. Import from here, not from the files beside it.

export { default as PlumeChart } from './PlumeChart.svelte';
export { default as SeriesChart } from './SeriesChart.svelte';
// For a chart of your own kind: the caption, legend, description and table, and the drawing area.
export { default as ChartFrame } from './ChartFrame.svelte';
export { default as PlotArea } from './PlotArea.svelte';
export { fixed } from './data';
export type { Band, CategorySeries, Domain, LegendItem, ReferenceRange, ReferenceSeries, TableData } from './data';
export { REFERENCE, seriesColour } from './palette';
