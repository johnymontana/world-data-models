/** The files of the scenarios pack that a FaIR run reads, for `<PackSources>`: four for any run, and one per scenario. */
export const fairFiles = (scenarios: readonly string[]): string[] => [
	'species_configs_properties.csv',
	'calibrated_constrained_parameters.csv',
	'emissions_historical.csv',
	...scenarios.map((id) => `emissions_${id}.csv`),
	'forcing_solar_volcanic.csv'
];
