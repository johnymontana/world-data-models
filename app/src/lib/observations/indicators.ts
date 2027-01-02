// What the page shows for each indicator and how its datasets are combined.
// The numbers are in the pack; only choices of period and wording are here.

import type { Aligned, Alignment, Years } from './series';

export interface Indicator {
	/** As in the pack's manifest. */
	id: string;
	title: string;
	/** Names the vertical axis, baseline included. */
	axis: string;
	/** Decimals shown. */
	digits: number;
	/** Null: the datasets are shown as published. */
	alignment: Alignment | null;
	/** What the values shown are relative to, for the download and the text; empty for absolute values. */
	baseline: string;
	/** Datasets in the headline mean and range. Default: all. */
	headline?: string[];
	/** The change since this period is stated too. */
	reference: Years;
	/** First year of the chart. */
	start: number;
	zero: boolean;
	/** Said once, under the headline. */
	about: string;
	/** What the series leave out. */
	leavesOut: string;
}

/** The datasets that count in an indicator's means and ranges, wherever the page states one. */
export const headlineDatasets = (indicator: Indicator, datasets: readonly Aligned[]): Aligned[] =>
	datasets.filter((d) => !indicator.headline || indicator.headline.includes(d.info.id));

// The FaIR comparison and sensitivity experiment keep their original comparison set
// as new series join the observational headline.
const comparisonIds = ['temperature-hadcrut5', 'temperature-era5', 'temperature-jma'];
export const comparisonTemperatures = (datasets: readonly Aligned[]): Aligned[] =>
	datasets.filter((d) => comparisonIds.includes(d.info.id));

const gas = (id: string, title: string, unit: string, reference: Years, digits: number, about: string): Indicator => ({
	id,
	title,
	axis: `${unit} in dry air`,
	digits,
	alignment: null,
	baseline: '',
	headline: [`${id}-noaa-global`],
	reference,
	start: 1850,
	zero: false,
	about,
	leavesOut: 'Annual means hide the seasonal cycle. Networks use slightly different calibration scales and sites, which is why the lines are not identical.'
});

export const INDICATORS: Indicator[] = [
	{
		id: 'temperature',
		title: 'Global surface temperature',
		axis: '°C above 1850–1900',
		digits: 2,
		alignment: { baseline: { from: 1850, to: 1900 }, overlap: { from: 1981, to: 2010 }, anchor: 'temperature-igcc' },
		baseline: '1850–1900 mean',
		headline: [...comparisonIds, 'temperature-berkeley', 'temperature-noaaglobaltemp', 'temperature-gistemp'],
		reference: { from: 1961, to: 1990 },
		start: 1850,
		zero: true,
		about:
			'One year above 1.5 °C is not a breach of the Paris Agreement’s limit, which is about the average over some 20 years.',
		leavesOut:
			'The range measures disagreement between datasets. They share stations and ships, so they are not independent. ERA5 uses air temperature everywhere. Other series use sea surface temperature over open water. Aligning short records to one reference also leaves uncertainty about the early temperature out of the range.'
	},
	gas('co2', 'Carbon dioxide', 'ppm', { from: 1981, to: 1990 }, 1, 'The headline is the global mean from NOAA’s network. Mauna Loa is one mountain in Hawaii, with the longest direct record.'),
	gas('ch4', 'Methane', 'ppb', { from: 1985, to: 1994 }, 0, 'The headline is the global mean from NOAA’s network.'),
	gas('n2o', 'Nitrous oxide', 'ppb', { from: 2001, to: 2010 }, 1, 'The headline is the global mean from NOAA’s network.'),
	{
		id: 'sea-level',
		title: 'Global mean sea level',
		axis: 'mm above 1995–2014',
		digits: 0,
		alignment: { baseline: { from: 1995, to: 2014 }, overlap: { from: 1993, to: 2010 } },
		baseline: '1995–2014 mean',
		headline: ['sea-level-altimetry-igcc', 'sea-level-altimetry-noaa'],
		reference: { from: 1993, to: 2002 },
		start: 1900,
		zero: true,
		about: 'The headline uses satellites only. Tide gauges reach back to 1900.',
		leavesOut:
			'A global mean: at a given coast, sinking land, currents and gravity matter as much. NOAA’s satellite series leaves out the slow sinking of the ocean floor since the ice age and everything beyond 66° latitude, so it rises less.'
	},
	{
		id: 'ocean-heat',
		title: 'Ocean heat content, 0–2000 m',
		axis: 'ZJ above 2005–2014',
		digits: 0,
		alignment: { baseline: { from: 2005, to: 2014 }, overlap: { from: 2005, to: 2014 } },
		baseline: '2005–2014 mean',
		reference: { from: 1971, to: 1980 },
		start: 1955,
		zero: true,
		about: 'A zettajoule (ZJ) is 10²¹ joules. The IGCC series is an assessment built from several analyses, so the two lines are not independent.',
		leavesOut: 'The ocean below 2000 m. Before the Argo floats of the early 2000s the deeper ocean was sparsely measured, and the datasets fill the gaps differently.'
	},
	{
		id: 'arctic-sea-ice',
		title: 'Arctic sea ice in September',
		axis: 'million km²',
		digits: 2,
		alignment: null,
		baseline: '',
		reference: { from: 1981, to: 2010 },
		start: 1979,
		zero: true,
		about: 'The mean extent in September, when the ice is at its smallest.',
		leavesOut: 'One dataset, so no spread can be shown: the terms of the other well-known one are unclear. Extent counts the whole of every grid cell that has enough ice in it, so it is larger than the area of the ice. It says nothing about thickness.'
	},
	{
		id: 'antarctic-sea-ice',
		title: 'Antarctic sea ice in February',
		axis: 'million km²',
		digits: 2,
		alignment: null,
		baseline: '',
		reference: { from: 1981, to: 2010 },
		start: 1979,
		zero: true,
		about: 'The mean extent in February, when the ice is at its smallest.',
		leavesOut: 'One dataset, so no spread can be shown: the terms of the other well-known one are unclear. Extent counts the whole of every grid cell that has enough ice in it, so it is larger than the area of the ice. It says nothing about thickness.'
	},
	{
		id: 'glaciers',
		title: 'Glacier mass',
		axis: 'm water equivalent since 1970',
		digits: 1,
		alignment: null,
		baseline: '1970',
		reference: { from: 1991, to: 2000 },
		start: 1950,
		zero: true,
		about: 'The cumulative mass change of the reference glaciers, as the depth of water spread over their area.',
		leavesOut: 'About 60 glaciers with long records stand for all the world’s glaciers. The ice sheets of Greenland and Antarctica are not included.'
	}
];
