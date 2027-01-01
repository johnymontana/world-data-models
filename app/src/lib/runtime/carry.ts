// Carrying rows from one store to another without changing a value.
//
// The engine answers in JSON text and takes parameters as JSON text. Read as
// text, a FLOAT keeps its point or exponent (`1.0`), an INTEGER all its digits
// and a finite float every bit, so the rows are passed on unparsed.
//
// JSON has no form for the other types. The engine writes NaN, the infinities
// and temporals as strings, and points and vectors as maps, and would read them
// back as just that. Where a value looks like one of those, the engine is asked
// for its type, and the read is refused unless it is what it looks like.

/** One step into a row's value: a map key, or every element of a list. */
type Step = { key: string } | 'each';

interface Suspect {
	path: Step[];
	/** A string that could be a NaN or an infinity, so a FLOAT here is no reassurance. */
	nonFinite: boolean;
	isMap: boolean;
}

const NON_FINITE = /^(NaN|-?Infinity)$/;
/** How dates, times and durations begin, with room to spare: a false alarm only costs a query. */
const TEMPORAL = /^([+-]?\d{4,}-\d\d|\d\d:\d\d|[+-]?P[-+.\dT])/;
const SAFE = new Set(['STRING', 'INTEGER', 'BOOLEAN', 'MAP', 'LIST', 'NOTHING', 'NULL', 'NOT']);

/** Places in the rows that hold a string or map which may stand for another type, each once. */
function findSuspects(rows: Record<string, unknown>[]): Suspect[] {
	const found = new Map<string, Suspect>();
	const add = (path: Step[], nonFinite: boolean, isMap: boolean) => {
		const id = JSON.stringify(path);
		const known = found.get(id);
		if (!known) found.set(id, { path, nonFinite, isMap });
		else {
			known.nonFinite ||= nonFinite;
			known.isMap ||= isMap;
		}
	};
	const walk = (value: unknown, path: Step[]): void => {
		if (typeof value === 'string') {
			if (NON_FINITE.test(value)) add(path, true, false);
			else if (TEMPORAL.test(value)) add(path, false, false);
		} else if (Array.isArray(value)) {
			const inside: Step[] = [...path, 'each'];
			for (const item of value) walk(item, inside);
		} else if (value && typeof value === 'object') {
			const map = value as Record<string, unknown>;
			if (('srid' in map && 'crs' in map) || ('dim' in map && 'values' in map)) return add(path, false, true);
			// A node or relationship: Cypher reads its properties from the entity itself.
			const entity = 'kind' in map && 'id' in map && map.properties && typeof map.properties === 'object';
			for (const [key, item] of Object.entries(entity ? (map.properties as object) : map)) walk(item, [...path, { key }]);
		}
	};
	for (const row of rows) for (const [column, value] of Object.entries(row)) walk(value, [{ key: column }]);
	return [...found.values()];
}

const quote = (name: string) => '`' + name.replaceAll('`', '``') + '`';
const literal = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/** Cypher for the type, or the nested lists of types, found along `path` from `base`. */
function typeOf(base: string, [step, ...rest]: Step[], depth = 0): string {
	if (step === undefined) return `valueType(${base})`;
	if (step === 'each') {
		// The same property may be a list in one row and not in another.
		const list = `CASE WHEN valueType(${base}) STARTS WITH 'LIST' THEN ${base} ELSE [] END`;
		return `[x${depth} IN ${list} | ${typeOf(`x${depth}`, rest, depth + 1)}]`;
	}
	// The first key is the column.
	return typeOf(base === '' ? quote(step.key) : `${base}[${literal(step.key)}]`, rest, depth);
}

const describe = (path: Step[]) => path.map((step) => (step === 'each' ? '[]' : step.key)).join('.').replaceAll('.[]', '[]');

/** The elements of the envelope's `rows`, each as the engine wrote it. */
export function rowTexts(envelope: string): string[] {
	const rows: string[] = [];
	// Quotes inside a string are escaped, so this can only match the key itself.
	const open = '"rows":[';
	let depth = 0;
	let start = 0;
	for (let i = envelope.indexOf(open) + open.length; i < envelope.length; i += 1) {
		const c = envelope[i];
		if (c === '"') {
			for (i += 1; envelope[i] !== '"'; i += 1) if (envelope[i] === '\\') i += 1;
		} else if (c === '{') {
			if (depth === 0) start = i;
			depth += 1;
		} else if (c === '}') {
			depth -= 1;
			if (depth === 0) rows.push(envelope.slice(start, i + 1));
		} else if (c === ']' && depth === 0) break;
	}
	return rows;
}

/**
 * Run a read and return its rows as JSON texts that the engine will read back
 * as the same values, or throw what `refuse` makes of the reason why not.
 */
export function carriedRows(
	cypher: string,
	execute: (cypher: string) => { json: string; rows: Record<string, unknown>[] },
	refuse: (message: string) => Error
): string[] {
	const { json, rows } = execute(cypher);
	const suspects = findSuspects(rows);
	if (suspects.length > 0) {
		const columns = suspects.map(({ path }, i) => `collect(DISTINCT ${typeOf('', path)}) AS t${i}`);
		const probe = `CALL () {\n${cypher.replace(/[\s;]+$/, '')}\n}\nRETURN ${columns.join(', ')}`;
		const advice = 'Return it as text or parts (toString(x), p.x) and rebuild it in the write.';
		let types: Record<string, unknown>;
		try {
			types = execute(probe).rows[0]!;
		} catch (err) {
			throw refuse(`cannot tell the type of "${describe(suspects[0]!.path)}", so it cannot be carried to another store safely. ${advice} (${(err as Error).message})`);
		}
		suspects.forEach(({ path, nonFinite, isMap }, i) => {
			const seen = [types[`t${i}`]].flat(Infinity) as string[];
			const words = seen.flatMap((type) => type.match(/[A-Z]+/g) ?? []);
			const lost = words.find((word) => !SAFE.has(word) && (word !== 'FLOAT' || nonFinite));
			if (lost || !words.includes(isMap ? 'MAP' : 'STRING')) {
				const what = lost === 'FLOAT' ? 'a FLOAT that is NaN or infinite' : `of type ${seen.join(' or ') || 'unknown'}`;
				throw refuse(`"${describe(path)}" is ${what}, which cannot be carried to another store unchanged. ${advice}`);
			}
		});
	}
	return rowTexts(json);
}
