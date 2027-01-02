// The still-water model ends at the flooded cells. Driving distances also
// depend on the selected junction and the separate street bundle.
import type { CoastGrid, Projection } from '../../coast/grid';
import type { NewRun } from '../../session/run-registry';
import type { ModelModule } from '../wasm';

interface FloodReading {
	riseMm: number;
	water: number;
	areaM2: number;
	floodedCells: number;
}

/** Record the height supplied to the model and how it was obtained. */
export function describeInundationRun(
	{ crate, version, sha256 }: Pick<ModelModule, 'crate' | 'version' | 'sha256'>,
	{ identity, manifest, files }: Pick<CoastGrid, 'identity' | 'manifest' | 'files'>,
	{ riseMm, water, areaM2, floodedCells }: FloodReading,
	projection?: Projection
): NewRun {
	const { mean_sea_level: mean } = manifest;
	const id = projection?.scenario;
	return {
		model: { crate, version, sha256, name: 'connected-inundation' },
		scenario: id ? { id, label: id.replace(/^ssp(\d)(\d)(\d)$/, 'SSP$1-$2.$3') } : null,
		inputs: {
			place: manifest.place.id, neighbours: 8, datum: mean.datum, gaugePeriod: mean.period,
			riseMm, waterMm: water,
			...(projection && { projectionYear: projection.year, quantile: projection.quantile })
		},
		// The menu loads the projection table even for a fixed-level run.
		packs: [{ ...identity, files: projection ? files : files.filter((path) => path !== manifest.sea_level.file) }],
		summary: [
			{ name: 'illustrative flooded land', value: areaM2, unit: 'm²' },
			{ name: 'flooded land cells', value: floodedCells, unit: 'cells' }
		]
	};
}
