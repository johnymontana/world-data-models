import type { StandingStore } from '../runtime/shared';

export interface Citation {
	store: Exclude<StandingStore, 'atlas'>;
	id: string;
}

export type Action =
	| { tool: 'schema'; store: StandingStore }
	| { tool: 'query'; store: StandingStore; cypher: string }
	| { tool: 'claim'; id: string }
	| { tool: 'current_run' }
	| { tool: 'open_page'; route: string }
	| { tool: 'answer'; text: string; citations: Citation[] };

const record = (properties: Record<string, object>) => ({
	type: 'object', properties, required: Object.keys(properties), additionalProperties: false
});
const string = { type: 'string' };
const choice = (...values: string[]) => ({ type: 'string', enum: values });
const store = choice('knowledge', 'atlas', 'workspace', 'library');
const source = choice('knowledge', 'library', 'workspace');

// Both providers need a root object and all fields required on every variant.
export const schema = record({
	action: {
		anyOf: [
			record({ tool: choice('schema'), store }),
			record({ tool: choice('query'), store, cypher: string }),
			record({ tool: choice('claim'), id: string }),
			record({ tool: choice('current_run') }),
			record({ tool: choice('open_page'), route: string }),
			record({
				tool: choice('answer'), text: string,
				citations: { type: 'array', items: record({ store: source, id: string }) }
			})
		]
	}
});

function exact(item: unknown, ...keys: string[]): item is Record<string, unknown> {
	return !!item && typeof item === 'object' && !Array.isArray(item) &&
		Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key));
}
function field(item: unknown, length: number): item is string {
	return typeof item === 'string' && item.length <= length && !!item.trim();
}
function citation(item: unknown): item is Citation {
	return exact(item, 'store', 'id') && field(item.store, 16) && source.enum.includes(item.store) && field(item.id, 160);
}

/** Never trust even constrained JSON. Rebuild in field order for duplicate detection. */
export function parseAction(output: unknown): Action | undefined {
	if (!exact(output, 'action') || !exactTool(output.action)) return;
	const a = output.action;
	switch (a.tool) {
		case 'query':
		case 'schema': {
			if (!field(a.store, 16) || !store.enum.includes(a.store)) return;
			const name = a.store as StandingStore;
			if (a.tool === 'query' && exact(a, 'tool', 'store', 'cypher') && field(a.cypher, 1600))
				return { tool: a.tool, store: name, cypher: a.cypher.trim() };
			if (a.tool === 'schema' && exact(a, 'tool', 'store')) return { tool: a.tool, store: name };
			return;
		}
		case 'claim':
			if (exact(a, 'tool', 'id') && field(a.id, 160)) return { tool: a.tool, id: a.id };
			return;
		case 'current_run':
			if (exact(a, 'tool')) return { tool: a.tool };
			return;
		case 'open_page':
			if (exact(a, 'tool', 'route') && field(a.route, 160)) return { tool: a.tool, route: a.route };
			return;
		case 'answer':
			if (exact(a, 'tool', 'text', 'citations') && field(a.text, 2400) && Array.isArray(a.citations)
				&& a.citations.length <= 8 && a.citations.every(citation))
				return { tool: a.tool, text: a.text, citations: a.citations };
	}
}

function exactTool(item: unknown): item is Record<string, unknown> {
	return !!item && typeof item === 'object' && Object.hasOwn(item, 'tool');
}
