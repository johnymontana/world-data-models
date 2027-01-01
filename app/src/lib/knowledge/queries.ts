// What the knowledge page asks its stores: all of its Cypher is here.
//
// Relate has no query across stores. A link from the visitor's `library` to the
// shared graph is a list of ids in a property named `ref_<relationship>`
// (docs/features/knowledge-format.md), so a view that needs both reads the ids
// in one store and passes them as parameters to a query on the other.

import {
	TYPES,
	entryTitle,
	locatorText,
	normaliseDoi,
	parseEntry,
	type Claim,
	type Entry,
	type EntryType,
	type EvidenceBasis,
	type Properties
} from '../../../../knowledge/core/index.mjs';
import type { Params, Row } from '../runtime';

/** The store an entry is in: the project's reviewed graph, or what the visitor imported. */
export type Origin = 'knowledge' | 'library';

/** The part of the coordinator the queries use. */
export interface Reader {
	query(store: string, cypher: string, params?: Params): Promise<{ rows: Row[] }>;
}

export interface Item {
	id: string;
	type: EntryType;
	origin: Origin;
	title: string;
	/** The node's properties, as knowledge/core/graph.mjs writes them. */
	p: Properties;
	/** For a claim: what it rests on. Empty for anything else. */
	sources: Item[];
}

export interface Link {
	/** Relationship type, such as `SUPPORTED_BY`. */
	rel: string;
	direction: 'out' | 'in';
	id: string;
	/** Null if a library entry names an entry the shared graph does not have. */
	item: Item | null;
	/** For `SUPPORTED_BY`: the place in the source, and how much of it was read. */
	locator?: string;
	evidence?: EvidenceBasis;
}

export interface EntryDetail {
	item: Item;
	links: Link[];
	/** For an open question: the claims about the concepts it is about. */
	related: Item[];
}

export interface TypeCount {
	type: EntryType;
	knowledge: number;
	library: number;
}

/** A statement a view ran, for its "Cypher behind this view". */
export interface Asked {
	store: Origin;
	cypher: string;
	params: Params;
}

export const ENTRY_TYPES = Object.keys(TYPES) as EntryType[];

const COUNTS = `MATCH (n)
UNWIND labels(n) AS type
RETURN type, count(*) AS n`;

const LIST = `MATCH (n)
WHERE labels(n)[0] = $type
RETURN labels(n)[0] AS type, properties(n) AS p`;

/**
 * The fields searched are those a list shows and those an entry's own view
 * describes it with. A status every entry has unless something is wrong is left
 * out: "current" would otherwise find every claim. The text is brought to one
 * form as `fold` does it with the words.
 */
const SEARCH = `MATCH (n)
WHERE labels(n)[0] IN $types
WITH n, replace(toLower(normalize(reduce(text = '', part IN [
  n.statement, n.question, n.title, n.name, n.code, n.definition, n.summary, n.design, n.framing, n.structure,
  n.container, n.doi, n.quantity_text, n.quantity_context, n.unit, n.basis_label, n.locator, n.as_of,
  n.kind_label, n.year, n.version, n.licence, n.peer_review_basis, n.family, n.manifest, n.key, replace(n.key, '-', ' ')
] + coalesce(n.aliases, []) + coalesce(n.authors, []) + coalesce(n.licences, []) + coalesce(n.confidence, []) + coalesce(n.leaves_out, [])
  + [state IN [n.status, n.verification, n.evidence_basis] WHERE NOT state IN ['current', 'checked', 'full-text']]
  | text + ' ' + coalesce(toString(part), '')), NFKC)), '\u2212', '-') AS text
WHERE all(word IN $words WHERE text CONTAINS word)
RETURN labels(n)[0] AS type, properties(n) AS p`;

const BY_IDS = `MATCH (n)
WHERE n.key IN $ids
RETURN labels(n)[0] AS type, properties(n) AS p`;

const LINKS_OUT = `MATCH (n)-[r]->(m)
WHERE n.key = $id
RETURN type(r) AS rel, r.locator AS locator, r.evidence_basis AS evidence, labels(m)[0] AS type, properties(m) AS p
ORDER BY rel, m.key`;

const LINKS_IN = `MATCH (n)<-[r]-(m)
WHERE n.key = $id
RETURN type(r) AS rel, r.locator AS locator, r.evidence_basis AS evidence, labels(m)[0] AS type, properties(m) AS p
ORDER BY rel, m.key`;

/** Library entries that name an entry of the shared graph, with the property that does. */
const REFERRING = `MATCH (m)
UNWIND [name IN keys(m) WHERE name STARTS WITH 'ref_'] AS ref
WITH m, ref
WHERE $id IN m[ref]
RETURN ref, labels(m)[0] AS type, properties(m) AS p
ORDER BY ref, m.key`;

const CLAIMS_ABOUT = `MATCH (c:Claim)-[:ABOUT]->(topic)
WHERE topic.key IN $ids
RETURN DISTINCT 'Claim' AS type, properties(c) AS p`;

const LOCAL_CLAIMS_ABOUT = `MATCH (c:Claim)
WHERE any(id IN coalesce(c.ref_about, []) WHERE id IN $ids)
RETURN 'Claim' AS type, properties(c) AS p`;

const SOURCES_OF = `MATCH (c:Claim)-[:SUPPORTED_BY]->(s:Source)
WHERE c.key IN $ids
RETURN c.key AS claim, 'Source' AS type, properties(s) AS p
ORDER BY claim, s.key`;

const toItem = (origin: Origin, row: Row): Item => {
	const p = row.p as Item['p'];
	const type = row.type as EntryType;
	return { id: String(p.key), type, origin, title: entryTitle({ ...p, type } as unknown as Entry), p, sources: [] };
};

const REF = 'ref_';
const refs = (item: Item): [rel: string, ids: string[]][] =>
	Object.entries(item.p)
		.filter(([name]) => name.startsWith(REF))
		.map(([name, ids]) => [name.slice(REF.length).toUpperCase(), ids as string[]]);

/** Where a library claim cites a source of the shared graph: the relationship that would say so cannot exist. */
function citation(claim: Item, source: string): Pick<Link, 'locator' | 'evidence'> {
	const entry = parseEntry(String(claim.p.entry_json)) as Claim;
	const support = entry.supported_by.find((s) => s.source === source);
	return support ? { locator: locatorText(support.locator), evidence: support.evidence_basis } : {};
}

/** The project's own assessed values. An import that calls itself assessed stands with the other results. */
export const isAssessed = (item: Item): boolean => item.origin === 'knowledge' && item.p.basis === 'assessed';

const byTitle = (a: Item, b: Item) => a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en');
/** Assessed values first, then other results from the oldest to the newest. */
export const byStanding = (a: Item, b: Item): number =>
	Number(isAssessed(b)) - Number(isAssessed(a)) || String(a.p.as_of).localeCompare(String(b.p.as_of)) || a.id.localeCompare(b.id, 'en');

/** One form for what looks the same or nearly so: "CO₂" and "co2", "m⁻²" and "m-2". */
const fold = (text: string): string => text.normalize('NFKC').toLowerCase().replaceAll('\u2212', '-');

/** What a search looks for: a DOI in any spelling as one word, anything else word by word. */
export function searchWords(text: string): string[] {
	const doi = normaliseDoi(text);
	return doi ? [fold(doi)] : [...new Set(fold(text).split(/\s+/).filter(Boolean))];
}

/** The questions one view asks. Make a new one per view: `asked` is what it ran. */
export class KnowledgeQueries {
	readonly asked: Asked[] = [];

	/** `library`: whether to read the visitor's library beside the shared graph. */
	constructor(
		private readonly reader: Reader,
		private readonly library: boolean
	) {}

	private get stores(): Origin[] {
		return this.library ? ['knowledge', 'library'] : ['knowledge'];
	}

	private async rows(store: Origin, cypher: string, params: Params = {}): Promise<Row[]> {
		this.asked.push({ store, cypher, params });
		return (await this.reader.query(store, cypher, params)).rows;
	}

	private async items(store: Origin, cypher: string, params: Params): Promise<Item[]> {
		return (await this.rows(store, cypher, params)).map((row) => toItem(store, row));
	}

	private async everywhere(cypher: string, params: Params): Promise<Item[]> {
		return (await Promise.all(this.stores.map((store) => this.items(store, cypher, params)))).flat();
	}

	/** Entries of each type, in the order of the schema. */
	async counts(): Promise<TypeCount[]> {
		const found = { knowledge: new Map<unknown, number>(), library: new Map<unknown, number>() };
		await Promise.all(
			this.stores.map(async (store) => {
				for (const row of await this.rows(store, COUNTS)) found[store].set(row.type, Number(row.n));
			})
		);
		return ENTRY_TYPES.map((type) => ({ type, knowledge: found.knowledge.get(type) ?? 0, library: found.library.get(type) ?? 0 }));
	}

	async list(type: EntryType): Promise<Item[]> {
		return this.sorted(await this.everywhere(LIST, { type }));
	}

	/** Entries that hold every word of `text`: assessed values first, then those with all of the words in the title. */
	async search(text: string, type?: EntryType): Promise<Item[]> {
		const words = searchWords(text);
		if (words.length === 0) return [];
		const found = await this.sorted(await this.everywhere(SEARCH, { types: type ? [type] : ENTRY_TYPES, words }));
		const inTitle = (item: Item) => words.every((word) => fold(item.title).includes(word));
		// The sort is stable: within each part the order of a list stays.
		return found.sort((a, b) => Number(isAssessed(b)) - Number(isAssessed(a)) || Number(inTitle(b)) - Number(inTitle(a)));
	}

	/**
	 * One entry with its links in both directions, or null. An id is looked up in
	 * the shared graph first, unless `store` says where: a later version of the
	 * shared graph can use an id the visitor's library already has.
	 */
	async entry(id: string, store?: Origin): Promise<EntryDetail | null> {
		let item: Item | undefined;
		for (const origin of this.stores) {
			if (store && store !== origin) continue;
			[item] = await this.items(origin, BY_IDS, { ids: [id] });
			if (item) break;
		}
		if (!item) return null;
		const links = [...(await this.within(item)), ...(item.origin === 'library' ? await this.referred(item) : this.library ? await this.referring(item) : [])];
		const topics = item.type === 'OpenQuestion' ? links.filter((l) => l.rel === 'ABOUT' && l.direction === 'out').map((l) => l.id) : [];
		const related = topics.length > 0 ? await this.claimsAbout(topics) : [];
		await this.addSources([item, ...links.flatMap((l) => l.item ?? []), ...related]);
		return { item, links, related };
	}

	/** Links inside the entry's own store. */
	private async within(item: Item): Promise<Link[]> {
		const side = async (direction: Link['direction'], cypher: string): Promise<Link[]> =>
			(await this.rows(item.origin, cypher, { id: item.id })).map((row) => {
				const other = toItem(item.origin, row);
				const link: Link = { rel: String(row.rel), direction, id: other.id, item: other };
				if (row.locator) link.locator = String(row.locator);
				if (row.evidence) link.evidence = row.evidence as EvidenceBasis;
				return link;
			});
		return (await Promise.all([side('out', LINKS_OUT), side('in', LINKS_IN)])).flat();
	}

	/** From a library entry to the shared graph. An id that is not there stays, without an entry. */
	private async referred(item: Item): Promise<Link[]> {
		const wanted = refs(item).flatMap(([rel, ids]) => ids.map((id) => ({ rel, id })));
		if (wanted.length === 0) return [];
		const found = new Map((await this.items('knowledge', BY_IDS, { ids: [...new Set(wanted.map((w) => w.id))] })).map((i) => [i.id, i]));
		return wanted.map(({ rel, id }) => ({ rel, direction: 'out', id, item: found.get(id) ?? null, ...(rel === 'SUPPORTED_BY' && citation(item, id)) }));
	}

	/** From an entry of the shared graph to the library entries that name it. */
	private async referring(item: Item): Promise<Link[]> {
		return (await this.rows('library', REFERRING, { id: item.id })).map((row) => {
			const other = toItem('library', row);
			const rel = String(row.ref).slice(REF.length).toUpperCase();
			return { rel, direction: 'in', id: other.id, item: other, ...(rel === 'SUPPORTED_BY' && citation(other, item.id)) };
		});
	}

	private async claimsAbout(ids: string[]): Promise<Item[]> {
		const found = [...(await this.everywhere(CLAIMS_ABOUT, { ids })), ...(this.library ? await this.items('library', LOCAL_CLAIMS_ABOUT, { ids }) : [])];
		return [...new Map(found.map((item) => [`${item.origin}:${item.id}`, item])).values()].sort(byStanding);
	}

	private async sorted(items: Item[]): Promise<Item[]> {
		await this.addSources(items);
		const claims = items.filter((i) => i.type === 'Claim').sort(byStanding);
		return [...items.filter((i) => i.type !== 'Claim').sort(byTitle), ...claims];
	}

	/** Every claim is shown with what it rests on, wherever it is listed. */
	private async addSources(items: Item[]): Promise<void> {
		await Promise.all(
			this.stores.map(async (store) => {
				const claims = items.filter((i) => i.type === 'Claim' && i.origin === store);
				if (claims.length === 0) return;
				const ids = [...new Set(claims.map((c) => c.id))];
				for (const row of await this.rows(store, SOURCES_OF, { ids })) for (const claim of claims) if (claim.id === row.claim) claim.sources.push(toItem(store, row));
				const elsewhere = (claim: Item) => (claim.p.ref_supported_by as string[] | undefined) ?? [];
				const shared = [...new Set(claims.flatMap(elsewhere))];
				if (shared.length === 0) return;
				const found = await this.items('knowledge', BY_IDS, { ids: shared });
				for (const claim of claims) claim.sources.push(...found.filter((source) => elsewhere(claim).includes(source.id)));
			})
		);
	}
}
