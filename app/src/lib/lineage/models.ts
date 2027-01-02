// Which `Model` of the knowledge graph each model of a crate is. A run names
// its crate, the graph names models, and a crate can hold several.
//
// A new model adds its row here. recorded-runs.test.ts fails if a row, or a
// function that describes a run, names a model that is not in `knowledge`.

/** What to say beside an entry that describes a published model, if the module departs from it. */
export interface Difference {
	text: string;
	sources: { title: string; url: string }[];
}

interface RunModel {
	crate: string;
	model: string;
	differs?: Difference;
}

export const RUN_MODELS: readonly RunModel[] = [
	{ crate: 'wdm-fair', model: 'fair' },
	{ crate: 'wdm-inundation', model: 'connected-inundation' },
	{ crate: 'wdm-sd', model: 'world3' },
	{
		crate: 'wdm-ebm',
		model: 'budyko-ebm',
		// From the documentation of crates/wdm-ebm/src/latitude.rs, which has the equations.
		differs: {
			text: 'The module keeps the idea of the published model named below, a balance for each latitude with outgoing heat linear in temperature and a reflecting ice cap, but not its numbers or its heat exchange. The default settings are those of the class EBM_annual in climlab 0.9.2, among them 210 W m⁻² sent to space at 0 °C and 2 W m⁻² more for each degree. Heat moves between latitudes by diffusion, as in Sellers (1969) and North (1975). CO₂ acts through the formula of Myhre et al. (1998).',
			sources: [
				{ title: 'climlab', url: 'https://github.com/climlab/climlab' },
				{ title: 'Sellers (1969)', url: 'https://doi.org/10.1175/1520-0450(1969)008%3C0392:AGCMBO%3E2.0.CO;2' },
				{ title: 'North (1975)', url: 'https://doi.org/10.1175/1520-0469(1975)032%3C1301:ASTASC%3E2.0.CO;2' },
				{ title: 'Myhre et al. (1998)', url: 'https://doi.org/10.1029/98GL01908' }
			]
		}
	},
	{ crate: 'wdm-ebm', model: 'two-layer-ebm' }
];

/** The key of a crate's model in `knowledge`, if it holds exactly one that is known. */
export function soleModel(crate: string): string | undefined {
	const models = RUN_MODELS.filter((m) => m.crate === crate);
	return models.length === 1 ? models[0]!.model : undefined;
}

export const differenceOf = (model: string | undefined): Difference | null => RUN_MODELS.find((m) => m.model === model)?.differs ?? null;
