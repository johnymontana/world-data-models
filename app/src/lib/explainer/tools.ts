import { INTERACTIVE_EXPRESSION_BYTES, type Constellation } from '../runtime/constellation';
import type { Params, QueryResult, Row } from '../runtime/protocol';
import type { StandingStore } from '../runtime/shared';
import type { Action, Citation } from './actions';
import { measurementUnit } from './numbers';

type Request = Exclude<Action, { tool: 'answer' }>;
export interface Access {
	db: Pick<Constellation, 'query' | 'expressionMemoryLimit'>;
	consent?: { workspace?: boolean; library?: boolean };
	currentRunId?: string;
	/** Routes of published pages, supplied by the app. No navigation or fetch. */
	routes?: readonly string[];
}

const SCHEMA = `MATCH (n) UNWIND keys(n) AS field
RETURN labels(n)[0] AS label, collect(DISTINCT field) AS fields ORDER BY label LIMIT 20`;
const CLAIM = `MATCH (c:Claim {key:$id})
RETURN c.key AS id, c.statement AS statement, c.quantity_text AS quantity,
c.basis AS basis, c.confidence AS confidence, c.as_of AS as_of, c.status AS status, c.verification AS verification LIMIT 1`;
const RUN = `MATCH (r:Run {key:$id}) OPTIONAL MATCH (r)-[:PRODUCED]->(v:RunResult)
RETURN r.key AS id, r.model AS model, r.scenario_label AS scenario, v.name AS result,
v.value AS value, v.unit AS unit ORDER BY v.position LIMIT 20`;

export type Result =
	| { error: 'closed' | 'unavailable' | 'timeout' | 'refused' }
	| { route: string }
	| { store: StandingStore; rows: Row[]; truncated: boolean };
export interface Read {
	store: StandingStore;
	cypher: string;
	params: Params;
	rows?: number;
	ms: number;
}

const metadata = /^(?:key|id|doi|version|locator|page|url|sha256|hash|position|recorded_at|ref_.+)$/i;

function compact(store: StandingStore, data: QueryResult, evidence?: string[]): Result {
	const rows: Row[] = [];
	let truncated = data.columns.length > 8 || data.rows.length > 20;
	// Reserve one bracket here. The per-row separator also pays for the other.
	let remaining = 4799;
	for (const original of data.rows.slice(0, 20)) {
		const row: Row = Object.create(null);
		const whole = new Map<string, string>();
		for (const key of data.columns.slice(0, 8)) {
			if (key.length > 160) {
				truncated = true;
				continue;
			}
			const value = original[key];
			if (value == null) {
				row[key] = null;
				continue;
			}
			const text = typeof value === 'string' ? value : JSON.stringify(value);
			if (text.length > 160) {
				truncated = true;
				row[key] = text.slice(0, 159) + '…';
			} else {
				row[key] = typeof value === 'number' ? value : text;
				// Commas between JSON list items must never become digit group
				// separators. A map is not a measurement either.
				if ((typeof value === 'string' || typeof value === 'number') && !metadata.test(key)) whole.set(key, text);
			}
		}
		remaining -= JSON.stringify(row).length + 1;
		if (remaining < 0) {
			truncated = true;
			break;
		}
		rows.push(row);
		if (!evidence) continue;
		const validUnit = measurementUnit(original.unit) && whole.has('unit');
		for (const [key, value] of whole) {
			if (key === 'unit' && !validUnit) continue;
			if (key === 'value' && original.unit != null) {
				if (validUnit) evidence.push(value + ' ' + whole.get('unit'));
			} else if (key === 'low' || key === 'high') {
				if (key === 'low' && whole.has('high') && (validUnit || original.unit == null))
					evidence.push(value + ' to ' + whole.get('high') + ' ' + (whole.get('unit') ?? ''));
			} else evidence.push(value);
		}
	}
	return { store, rows, truncated };
}

/** Copy the permissions once. No step, including one requested by a paper, can extend them. */
export function tools({ db, consent, routes = [], currentRunId }: Access, signal?: AbortSignal) {
	const stores: StandingStore[] = ['knowledge', 'atlas'];
	if (consent?.workspace === true) stores.push('workspace');
	if (consent?.library === true) stores.push('library');
	const pages = [...new Set(routes.filter((route) => /^\/(?:[a-z0-9-]+\/)*[a-z0-9-]*$/.test(route) && route.length <= 160))];
	const evidence: string[] = [];
	const reads: Read[] = [];
	const bound = db.expressionMemoryLimit;
	if (!bound || !Number.isSafeInteger(bound) || bound < 1 || bound > INTERACTIVE_EXPRESSION_BYTES)
		throw new Error('The explainer requires stores opened with the interactive expression limit.');

	async function read(store: StandingStore, cypher: string, params: Params = {}) {
		signal?.throwIfAborted();
		const trace: Read = { store, cypher, params, ms: 0 };
		reads.push(trace);
		const start = performance.now();
		try {
			const data = await db.query(store, cypher, params, { timeoutMs: 1000 });
			trace.rows = data.rows.length;
			return data;
		} finally {
			trace.ms = performance.now() - start;
		}
	}

	async function perform(action: Request): Promise<Result> {
		try {
			switch (action.tool) {
				case 'query':
				case 'schema': {
					const { store } = action;
					if (!stores.includes(store)) return { error: 'closed' };
					if (action.tool === 'schema') return compact(store, await read(store, SCHEMA));
					return compact(store, await read(store, action.cypher), evidence);
				}
				case 'claim': {
					const shared = await read('knowledge', CLAIM, { id: action.id });
					if (shared.rows.length || !stores.includes('library')) return compact('knowledge', shared, evidence);
					return compact('library', await read('library', CLAIM, { id: action.id }), evidence);
				}
				case 'current_run':
					if (!stores.includes('workspace')) return { error: 'closed' };
					if (!currentRunId) return { error: 'unavailable' };
					return compact('workspace', await read('workspace', RUN, { id: currentRunId }), evidence);
				case 'open_page':
					return pages.includes(action.route) ? { route: action.route } : { error: 'unavailable' };
			}
		} catch (error) {
			// Engine messages can quote long or private values. Never send them back.
			return { error: error instanceof Error && /time(?:d? ?out| limit)/i.test(error.message) ? 'timeout' : 'refused' };
		}
	}

	async function supports({ store, id }: Citation) {
		if (!stores.includes(store)) return false;
		const label = store === 'workspace' ? 'Run' : 'Claim';
		try {
			const found = await read(store, `MATCH (n:${label} {key:$id}) RETURN n.key AS id LIMIT 1`, { id });
			return found.rows[0]?.id === id;
		} catch {
			return false;
		}
	}
	return { stores, routes: pages.slice(0, 100), evidence, reads, perform, supports };
}
