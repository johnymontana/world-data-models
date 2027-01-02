// What a user imported in this browser, in the `library` store. This module
// holds all the Cypher that writes it; the knowledge page reads it with its own
// (src/lib/knowledge/queries.ts). The contract, with what each property means, is
// in docs/features/knowledge-format.md, "The local library".
//
// Nobody reviews an import. Every node says so in its `label`, and nothing here
// writes to `knowledge`: links to the shared graph are lists of ids.
//
// An import is all the entries with one `source_id`, the work whose text was
// read. Importing that work again replaces them.

import {
	formatEntry,
	LIBRARY_STORE,
	linksOf,
	MAX_ENTRY_BYTES,
	parseEntry,
	provenanceProblems,
	shownStatus,
	toLibraryRows,
	TYPES,
	updatedClaims,
	validateEntries,
	type Entry,
	type EntryType,
	type Problem,
	type Provenance,
	type Provider
} from '../../../../knowledge/core/index.mjs';
import { RuntimeError, type Params, type QueryResult, type Statement, type StoreInfo, type WriteResult } from '../runtime';
import { announceImport } from './import-notices';
import type { Reference } from './reference';

/** What the library needs from the app: the coordinator, and the ways to open the stores. */
export interface LibraryHost {
	runtime: {
		query(store: string, cypher: string, params?: Params): Promise<QueryResult>;
		execute(store: string, cypher: string): Promise<unknown>;
		transaction(store: string, statements: Statement[]): Promise<WriteResult>;
		removeStore(store: string): Promise<void>;
		deleteStore(store: string): Promise<void>;
		takeOver(store: string): void;
	};
	/** Whether the store has files. Must not create any. */
	exists(): Promise<boolean>;
	/** Open the library. With `create` its files are made if it has none; otherwise it is then `absent`. */
	open(create: boolean): Promise<StoreInfo>;
	openKnowledge(): Promise<unknown>;
	reference(): Promise<Reference>;
	/** The date no entry may lie after, YYYY-MM-DD in UTC. */
	today?(): string;
}

/** Where an entry of an import differs from the rest of it. */
export type EachEntry = Record<string, Partial<Pick<Provenance, 'check_result' | 'user_confirmed' | 'evidence_basis'>>>;

/** The import breaks a rule. Nothing was written. */
export class ImportRefused extends Error {
	constructor(readonly problems: Problem[]) {
		super(problems.map(({ rule, id, field, message }) => `${[id, field].filter(Boolean).join(': ')} ${message} [${rule}]`.trim()).join('; '));
		this.name = 'ImportRefused';
	}
}

export interface ImportReport {
	source_id: string;
	/** Ids written, and those of an earlier import of this work that did not come back. */
	written: string[];
	removed: string[];
	/** True if this work had been imported before. */
	replaced: boolean;
}

export interface ImportRecord {
	source_id: string;
	/** Title of the work, or null if it is a source of the shared graph. */
	title: string | null;
	imported_at: string;
	provider: Provider;
	model: string;
	tool_version: string;
	text_sha256: string;
	entries: number;
	claims: number;
	/** How many entries the user confirmed, and for how many the independent check found a difference. */
	confirmed: number;
	failed_check: number;
}

export interface ImportList {
	/** Newest first. */
	imports: ImportRecord[];
	/** False before the first import and after the library was deleted. */
	exists: boolean;
	/** False if there is a library that this tab cannot read now. */
	available: boolean;
	/** Why not, in words for the UI. */
	reason: string;
}

/** A link from a local entry to the shared graph. */
export interface SharedLink {
	from: string;
	/** Name of the relationship, for example `CONTRASTS_WITH`. */
	relationship: string;
	id: string;
	/** What the `knowledge` store has under that id, or null if it has nothing. */
	node: { type: EntryType; properties: Record<string, unknown> } | null;
}

const SCHEMA = Object.keys(TYPES).map((label) => `CREATE CONSTRAINT IF NOT EXISTS FOR (n:${label}) REQUIRE n.key IS UNIQUE`);

const ENTRIES = 'MATCH (n) RETURN n.key AS key, n.source_id AS source_id, n.entry_json AS text ORDER BY key';

const IMPORTS = `
MATCH (n)
WITH n.source_id AS source_id, min(n.imported_at) AS imported_at, min(n.provider) AS provider, min(n.model) AS model,
  min(n.tool_version) AS tool_version, min(n.text_sha256) AS text_sha256, count(n) AS entries,
  sum(CASE WHEN n:Claim THEN 1 ELSE 0 END) AS claims, sum(CASE WHEN n.user_confirmed THEN 1 ELSE 0 END) AS confirmed,
  sum(CASE WHEN n.check_result = 'failed' THEN 1 ELSE 0 END) AS failed_check
OPTIONAL MATCH (s:Source {key: source_id})
RETURN source_id, s.title AS title, imported_at, provider, model, tool_version, text_sha256, entries, claims, confirmed, failed_check
ORDER BY imported_at DESC, source_id`;

const REFERENCES = `
MATCH (n) WHERE $from IS NULL OR n.key IN $from
UNWIND [name IN keys(n) WHERE name STARTS WITH 'ref_'] AS name
UNWIND n[name] AS id
RETURN n.key AS \`from\`, name, id ORDER BY \`from\`, name, id`;

const SHARED = 'MATCH (k) WHERE k.key IN $ids RETURN k.key AS id, labels(k)[0] AS type, properties(k) AS properties';

const CUT_OUTGOING = 'MATCH (n)-[r]->() WHERE n.key IN $keys DELETE r';
// Not DETACH: if anything still links to one of them, the whole write fails.
const DELETE_NODES = 'MATCH (n) WHERE n.key IN $keys DELETE n';
// Labels and relationship types come from the schema in knowledge/core, never from an entry.
const WRITE_NODES = (label: string) => `UNWIND $rows AS row MERGE (n:${label} {key: row.key}) SET n = row`;
const WRITE_RELATIONSHIPS = (from: string, type: string, to: string) =>
	`UNWIND $rows AS row MATCH (a:${from} {key: row.a}) MATCH (b:${to} {key: row.b}) CREATE (a)-[r:${type}]->(b) SET r = row.p`;
const SET_STATUS = 'UNWIND $rows AS row MATCH (c:Claim {key: row.key}) SET c.status = row.status';

export interface Stored {
	source_id: string;
	entry: Entry;
}

export class Library {
	/** Writes and import lists in this tab wait for each other. Only the store's owner writes. */
	private queue: Promise<unknown> = Promise.resolve();
	/** The opening of the store whose constraints are there. */
	private prepared = -1;

	constructor(private readonly host: LibraryHost) {}

	/** Whether anything was imported in this browser. Creates nothing and does not load the engine. */
	exists(): Promise<boolean> {
		return this.host.exists();
	}

	/**
	 * Write one import: every entry or none. The first one creates the library.
	 * Rejects with `ImportRefused` if a rule is broken, and with a `RuntimeError`
	 * that says why if another tab owns the library.
	 *
	 * Only the fields of `Provenance` are kept from `provenance` and `each`.
	 */
	import(entries: Entry[], provenance: Provenance, { each, preview }: { each?: EachEntry; preview?: Stored[] } = {}): Promise<ImportReport> {
		return this.alone(async () => {
			const reference = await this.host.reference();
			const planFor = (stored: Stored[]) => {
				// A handoff may have changed which entries a replacement would delete.
				// Check inside the same queue as the write, including after setup.
				if (preview && JSON.stringify(preview) !== JSON.stringify(stored)) {
					throw new ImportRefused([problem('changed', provenance.source_id, 'The library changed. Review the new contents before importing again.')]);
				}
				return this.plan(entries, provenance, each, reference, stored);
			};
			let info = await this.ready();
			if (!info) {
				// Before there is a store: a refused import must not leave an empty one.
				planFor([]);
				info = this.usable(await this.opened(true));
			}
			// From reading the store to queueing the write nothing is waited for, so
			// neither a handover to another tab nor its return fits in between.
			let plan = planFor(await this.stored());
			const { epoch } = info;
			if (this.prepared !== epoch) {
				for (const statement of SCHEMA) await this.host.runtime.execute(LIBRARY_STORE, statement);
				this.prepared = epoch;
				plan = planFor(await this.stored());
			}
			await this.host.runtime.transaction(LIBRARY_STORE, plan.statements);
			announceImport();
			return plan.report;
		});
	}

	/** The imports, one per work that was read. Does not reject because another tab owns the library. */
	list(): Promise<ImportList> {
		// A deletion must not fit between finding the store and reading it.
		return this.alone(async () => {
			try {
				if (!(await this.ready())) return { imports: [], exists: false, available: true, reason: '' };
				const { rows } = await this.host.runtime.query(LIBRARY_STORE, IMPORTS);
				return { imports: rows as unknown as ImportRecord[], exists: true, available: true, reason: '' };
			} catch (err) {
				if (!(err instanceof RuntimeError) || err.kind === 'engine') throw err;
				return { imports: [], exists: true, available: false, reason: err.message };
			}
		});
	}

	/** Entries and their import groups together, for previewing a replacement. */
	snapshot(): Promise<Stored[]> {
		return this.alone(async () => (await this.ready()) ? this.stored() : []);
	}

	/** Every entry in the source format, in order of id; with `source_id`, those of one import. `formatEntry` gives the file of each. */
	async entries(source_id?: string): Promise<Entry[]> {
		if (!(await this.ready())) return [];
		return (await this.stored()).filter((item) => source_id === undefined || item.source_id === source_id).map((item) => item.entry);
	}

	/**
	 * Remove one import. Rejects with `ImportRefused` if another import links to
	 * one of its entries. Resolves with the ids removed.
	 */
	remove(source_id: string): Promise<string[]> {
		return this.alone(async () => {
			if (!(await this.ready())) return [];
			const stored = await this.stored();
			const gone = stored.filter((item) => item.source_id === source_id).map((item) => item.entry.id);
			if (gone.length === 0) return [];
			const kept = stored.filter((item) => item.source_id !== source_id).map((item) => item.entry);
			const dangling = linksInto(kept, new Set(gone), 'which would no longer exist');
			if (dangling.length > 0) throw new ImportRefused(dangling);
			// A claim that a removed one had superseded stands again.
			const updated = updatedClaims(kept);
			const statuses = kept.flatMap((entry) => (entry.type === 'Claim' ? [{ key: entry.id, status: shownStatus(entry, updated) }] : []));
			await this.host.runtime.transaction(LIBRARY_STORE, [
				{ cypher: CUT_OUTGOING, params: { keys: gone } },
				{ cypher: DELETE_NODES, params: { keys: gone } },
				{ cypher: SET_STATUS, rowsJson: JSON.stringify(statuses) }
			]);
			return gone;
		});
	}

	/** Delete the library and its files. Nothing else is touched. Rejects if another tab owns it. */
	delete(): Promise<void> {
		return this.alone(async () => {
			if (!(await this.host.exists())) return;
			const info = await this.host.open(false);
			// One that cannot be opened can still be deleted.
			if (info.status === 'absent') return;
			if (info.status !== 'failed') this.usable(info);
			await this.host.runtime.deleteStore(LIBRARY_STORE);
		});
	}

	/** Ask the tab that owns the library to hand it to this one. Call `list` first; it says whether that is needed. */
	takeOver(): void {
		this.host.runtime.takeOver(LIBRARY_STORE);
	}

	/**
	 * The links from local entries to the shared graph, with what is there. Relate
	 * has no relationships across stores: the ids are read in `library` and passed
	 * to a query on `knowledge`. `from` limits it to some local entries.
	 */
	async sharedLinks(from?: string[]): Promise<SharedLink[]> {
		if (!(await this.ready())) return [];
		const { rows } = await this.host.runtime.query(LIBRARY_STORE, REFERENCES, { from: from ?? null });
		const links = rows as { from: string; name: string; id: string }[];
		if (links.length === 0) return [];
		await this.host.openKnowledge();
		const found = await this.host.runtime.query('knowledge', SHARED, { ids: [...new Set(links.map((link) => link.id))] });
		const nodes = new Map(found.rows.map(({ id, type, properties }) => [id as string, { type, properties } as SharedLink['node']]));
		return links.map(({ from, name, id }) => ({ from, relationship: name.slice('ref_'.length).toUpperCase(), id, node: nodes.get(id) ?? null }));
	}

	// ---- internals -----------------------------------------------------------

	private alone<T>(task: () => Promise<T>): Promise<T> {
		const next = this.queue.then(task);
		this.queue = next.catch(() => {});
		return next;
	}

	/** Open the library if there is one; null if not. Rejects, with the reason, if it cannot be used here now. */
	private async ready(): Promise<StoreInfo | null> {
		if (!(await this.host.exists())) return null;
		const info = await this.opened(false);
		return info.status === 'absent' ? null : this.usable(info);
	}

	private async opened(create: boolean): Promise<StoreInfo> {
		const info = await this.host.open(create);
		if (info.status !== 'failed') return info;
		// The cause may have passed, such as an engine that did not download.
		await this.host.runtime.removeStore(LIBRARY_STORE);
		return this.host.open(create);
	}

	private usable(info: StoreInfo): StoreInfo {
		if (info.status === 'ready') return info;
		const what = info.status === 'owned-elsewhere' ? 'belongs to another tab' : `is not ready (${info.status})`;
		throw new RuntimeError('unavailable', `Your library ${what}. ${info.detail}`.trim());
	}

	private async stored(): Promise<Stored[]> {
		const { rows } = await this.host.runtime.query(LIBRARY_STORE, ENTRIES);
		return rows.map((row) => ({ source_id: row.source_id as string, entry: parseEntry(row.text as string) as Entry }));
	}

	/** Check an import against the shared graph and the library, and say how to write it. Throws `ImportRefused`. */
	private plan(entries: Entry[], provenance: Provenance, each: EachEntry | undefined, reference: Reference, stored: Stored[]): { statements: Statement[]; report: ImportReport } {
		const incomplete = [provenance, ...entries.flatMap((entry) => (each?.[entry?.id] ? [{ ...provenance, ...each[entry.id] }] : []))].flatMap(provenanceProblems);
		if (incomplete.length > 0) throw new ImportRefused([...new Set(incomplete)].map((message) => problem('provenance', '', message)));
		if (entries.length === 0) throw new ImportRefused([problem('empty', '', 'the import has no entries')]);

		const { source_id } = provenance;
		const library = stored.map((item) => item.entry);
		const earlier = stored.filter((item) => item.source_id === source_id).map((item) => item.entry);
		const replaces = earlier.map((entry) => entry.id);
		const today = this.host.today?.() ?? new Date().toISOString().slice(0, 10);
		const broken = validateEntries(entries.map((entry) => ({ entry })), { reference: reference.entries, retired: reference.retired, today, local: { source: source_id, library, replaces } });
		if (broken.length > 0) throw new ImportRefused(broken);
		const unsupported = entries.flatMap(quantityProblems);
		if (unsupported.length > 0) throw new ImportRefused(unsupported);
		// `parseEntry` refuses a longer text, so the library could not be read again.
		const long = entries.filter((entry) => formatEntry(entry).length > MAX_ENTRY_BYTES);
		if (long.length > 0) throw new ImportRefused(long.map((entry) => problem('size', entry.id, `is larger than ${MAX_ENTRY_BYTES} bytes`)));

		// An id that comes back as another type is another node, and links to it would be lost.
		const types = new Map(entries.map((entry) => [entry.id, entry.type]));
		const retyped = earlier.filter((entry) => types.has(entry.id) && types.get(entry.id) !== entry.type).map((entry) => entry.id);
		// Validation lets another import link to an id that does not come back if the
		// shared graph has it by now. Its relationship is to the local node all the same.
		const dropped = replaces.filter((id) => !types.has(id));
		const kept = library.filter((entry) => !replaces.includes(entry.id));
		const lost = [
			...linksInto(kept, new Set(retyped), 'which would become another type of entry'),
			...linksInto(kept, new Set(dropped), 'which this import no longer has because the shared graph has it now. Remove the import with that link first')
		];
		if (lost.length > 0) throw new ImportRefused(lost);

		// This validates again: the contract is that nothing unchecked gets rows.
		const rows = toLibraryRows(entries, provenance, { reference: reference.entries, library, replaces, each });
		return {
			statements: [
				{ cypher: CUT_OUTGOING, params: { keys: replaces } },
				{ cypher: DELETE_NODES, params: { keys: [...rows.remove, ...retyped] } },
				...Object.entries(rows.nodes).map(([label, nodes]) => ({ cypher: WRITE_NODES(label), rowsJson: JSON.stringify(nodes) })),
				...rows.relationships.map(({ from, type, to, rows: links }) => ({ cypher: WRITE_RELATIONSHIPS(from, type, to), rowsJson: JSON.stringify(links) })),
				{ cypher: SET_STATUS, rowsJson: JSON.stringify(rows.statuses) }
			],
			report: { source_id, written: entries.map((entry) => entry.id), removed: rows.remove, replaced: earlier.length > 0 }
		};
	}
}

const problem = (rule: string, id: string, message: string, field = ''): Problem => ({ rule, id, path: '', field, message });

/** Only these three quantities become numeric properties. Other ranges stay in the JSON text. */
function quantityProblems(entry: Entry): Problem[] {
	if (entry.type !== 'Claim' || !entry.quantity) return [];
	const { value, ranges } = entry.quantity;
	const fields = { value, 'ranges[0].low': ranges?.[0]?.low, 'ranges[0].high': ranges?.[0]?.high };
	return Object.entries(fields).flatMap(([field, number]) => {
		// JSON.stringify writes 1e21 and above with an exponent. Below that,
		// even -(2 ** 63) is written as -9223372036854776000, outside i64.
		if (number === undefined || Math.abs(number) < 2 ** 63 || Math.abs(number) >= 1e21) return [];
		return [problem('integer-range', entry.id, 'is too large to store as a whole number. Try another unit.', `quantity.${field}`)];
	});
}

/** Links from `entries` to any of `ids`, as problems. */
const linksInto = (entries: Entry[], ids: Set<string>, why: string): Problem[] =>
	entries.flatMap((entry) => linksOf(entry).filter((link) => ids.has(link.id)).map((link) => problem('link', entry.id, `is in the library and points to ${link.id}, ${why}`, link.field)));

