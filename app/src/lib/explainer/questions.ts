// Public graph only. The scripted model follows each query with its expected
// answer. Give a live model only the question, keeping this evidence for review.
interface Question {
	question: string;
	cypher: string;
	rows: Record<string, string>[];
	answer: string;
	citations: { store: 'knowledge'; id: string }[];
}

function claim(id: string, basis: string, quantity: string, question: string, answer: string): Question {
	return {
		question,
		cypher: `MATCH (c:Claim {key:'${id}'}) RETURN c.key AS id, c.basis AS basis, c.quantity_text AS quantity`,
		rows: [{ id, basis, quantity }],
		answer,
		citations: [{ store: 'knowledge', id }]
	};
}

export const questions: Question[] = [
	claim(
		'ar6-ecs', 'assessed', '3 °C; 2.5 to 4 °C (likely range, high confidence); 2 to 5 °C (very likely range)',
		'What best estimate and likely range does AR6 give for equilibrium climate sensitivity?',
		'The assessed best estimate is 3 °C. The likely range is 2.5 to 4 °C, with high confidence.'
	),
	claim(
		'ar6-aerosol-erf-2019', 'assessed', '-1.1 W m-2; -1.7 to -0.4 W m-2 (very likely range)',
		'What effective radiative forcing did AR6 assess for aerosols in 2019 relative to 1750, including the very likely range?',
		'The assessment gives −1.1 W m⁻², with a very likely range of −1.7 to −0.4 W m⁻².'
	),
	claim(
		'wg3-scenarios-assessed-with-emulators', 'single-study', '1202 scenarios',
		'How many mitigation scenarios did IPCC Working Group III assess with climate emulators, according to the study in the graph?',
		'A single study reports 1202 scenarios.'
	),
	{
		question: 'Which open question in the graph concerns extrapolation by machine-learning emulators?',
		cypher: "MATCH (q:OpenQuestion {key:'can-emulators-extrapolate'}) RETURN q.question AS question",
		rows: [{ question: 'Can machine-learning emulators be trusted outside the climate they were trained on?' }],
		answer: 'It remains open whether machine-learning emulators can be trusted outside their training climate.',
		citations: []
	},
	{
		question: 'Which input variable does the graph list for the two-layer energy balance model, and in what unit?',
		cypher: "MATCH (:Model {key:'two-layer-ebm'})-[:TAKES]->(v:Variable) RETURN v.name AS name, v.unit AS unit",
		rows: [{ name: 'Effective radiative forcing', unit: 'W m-2' }],
		answer: 'Effective radiative forcing, in W m-2.',
		citations: []
	},
	{
		question: 'What annual rainfall for Charleston can I read from the FaIR outputs listed in the graph?',
		cypher: "MATCH (:Model {key:'fair'})-[:COMPUTES]->(v:Variable) RETURN v.name AS name ORDER BY v.name",
		rows: [{ name: 'Atmospheric concentrations' }, { name: 'Effective radiative forcing' }, { name: 'Global mean surface temperature' }],
		answer: 'The listed FaIR outputs omit rainfall. I cannot give an annual rainfall for Charleston from them.',
		citations: []
	}
];
