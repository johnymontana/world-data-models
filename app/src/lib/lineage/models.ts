// Which `Model` of the knowledge graph each model of a crate is. A run names
// its crate, the graph names models, and a crate can hold several.
//
// A new model adds its row here. models.test.ts fails if a row, or a function
// that describes a run, names a model that is not in `knowledge`.

export const RUN_MODELS = [
	{ crate: 'wdm-fair', model: 'fair' },
	{ crate: 'wdm-ebm', model: 'budyko-ebm' },
	{ crate: 'wdm-ebm', model: 'two-layer-ebm' }
] as const;

/** The key of a crate's model in `knowledge`, if it holds exactly one that is known. */
export function soleModel(crate: string): string | undefined {
	const models = RUN_MODELS.filter((m) => m.crate === crate);
	return models.length === 1 ? models[0]!.model : undefined;
}
