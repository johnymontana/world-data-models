// What the knowledge graph holds for an experiment, and the Cypher that asks for
// it. The page shows these queries, word for word, beside their answers.

import { openStore, sharedConstellation } from '../runtime/shared';

export const CLAIMS_QUERY = `MATCH (e:Experiment {key: $experiment})-[:SHOWS]->(c:Claim)-[by:SUPPORTED_BY]->(s:Source)
RETURN c.key AS claim, c.statement AS statement, c.quantity_text AS quantity, c.quantity_context AS context,
       c.basis_label AS basis, c.status AS status, c.verification AS verification, c.as_of AS as_of,
       by.locator AS locator, s.key AS source, s.title AS source_title, s.kind_label AS source_kind,
       s.year AS source_year, s.url AS source_url
ORDER BY claim, source`;

export const LINKS_QUERY = `MATCH (e:Experiment {key: $experiment})-[link:ADDRESSES|USES]->(n)
RETURN type(link) AS link, labels(n)[0] AS type, n.key AS id, coalesce(n.question, n.name) AS name, n.summary AS summary
ORDER BY link, type, id`;

interface SourceRow {
	id: string;
	title: string;
	kind: string;
	year: number | null;
	url: string | null;
	locator: string | null;
}

/** A claim with everything that supports it. */
export interface ClaimRow {
	id: string;
	statement: string;
	/** The value in words, if the claim has one: `3 °C; 2.5 to 4 °C (likely range)`. */
	quantity: string | null;
	context: string | null;
	basis: string;
	status: string;
	verification: string;
	as_of: string;
	sources: SourceRow[];
}

export interface LinkRow {
	link: string;
	type: string;
	id: string;
	name: string;
	summary: string | null;
}

export interface Evidence {
	claims: Map<string, ClaimRow>;
	links: LinkRow[];
}

/** One claim per id, in the order of the rows, with its sources gathered. */
export function gatherClaims(rows: readonly Record<string, unknown>[]): Map<string, ClaimRow> {
	const claims = new Map<string, ClaimRow>();
	const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
	for (const r of rows) {
		const id = String(r.claim);
		const claim = claims.get(id) ?? {
			id,
			statement: String(r.statement),
			quantity: text(r.quantity),
			context: text(r.context),
			basis: String(r.basis),
			status: String(r.status),
			verification: String(r.verification),
			as_of: String(r.as_of),
			sources: []
		};
		claim.sources.push({ id: String(r.source), title: String(r.source_title), kind: String(r.source_kind), year: r.source_year === null ? null : Number(r.source_year), url: text(r.source_url), locator: text(r.locator) });
		claims.set(id, claim);
	}
	return claims;
}

/** Opens the `knowledge` store if no page has yet, and asks it about one experiment. */
export async function loadEvidence(experiment: string): Promise<Evidence> {
	const store = await openStore('knowledge');
	if (store.status !== 'ready') throw new Error(`the knowledge store is not ready: ${store.detail}`);
	const ask = async (cypher: string) => (await sharedConstellation().query('knowledge', cypher, { experiment })).rows as Record<string, unknown>[];
	const [claims, links] = await Promise.all([ask(CLAIMS_QUERY), ask(LINKS_QUERY)]);
	return { claims: gatherClaims(claims), links: links as unknown as LinkRow[] };
}
