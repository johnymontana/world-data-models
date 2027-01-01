// Carrying rows from one store to another without changing a value.
//
// The engine answers in JSON text and takes parameters as JSON text. Read as
// text, a FLOAT keeps its point or exponent (`1.0`), an INTEGER all its digits
// and a finite float every bit, so the rows are passed on unparsed.
//
// JSON has no form for the other types. The engine writes NaN, the infinities,
// temporals and UUIDs as strings, and points and vectors as maps, and would read
// them back as just that. Where a value could be one of those, the engine is
// asked for its type, and the read is refused unless it is what it looks like.
//
// A node or relationship crosses as the map the engine writes for it, with its
// values under `properties`. Whether a map is one is also the engine's to say:
// any map may have the same keys.

import { ident } from './pack';

/** One step into a row's value: a map key, or every element of a list. */
type Step = { key: string } | 'each';

interface Suspect {
	path: Step[];
	isMap: boolean;
}

/**
 * Text that could be another type's: NaN, an infinity, or anything with a digit
 * and no space, as every temporal and UUID has. Most of it is ordinary text; a
 * false alarm only costs a query. Values can be long, so each test is a single pass.
 */
const couldBeTyped = (text: string) => /^(NaN|-?Infinity)$/.test(text) || (/\d/.test(text) && !/\s/.test(text));
const SAFE = new Set(['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'MAP', 'NODE', 'RELATIONSHIP', 'PATH', 'LIST', 'NOTHING', 'NULL', 'NOT']);

/** Places in the rows that hold a string or map which may stand for another type, each once. */
function findSuspects(rows: Record<string, unknown>[]): Suspect[] {
	const found = new Map<string, Suspect>();
	const add = (path: Step[], isMap: boolean) => {
		const id = JSON.stringify(path);
		const known = found.get(id);
		if (known) known.isMap ||= isMap;
		else found.set(id, { path, isMap });
	};
	const walk = (value: unknown, path: Step[]): void => {
		if (typeof value === 'string') {
			if (couldBeTyped(value)) add(path, false);
		} else if (Array.isArray(value)) {
			const inside: Step[] = [...path, 'each'];
			for (const item of value) walk(item, inside);
		} else if (value && typeof value === 'object') {
			if (('srid' in value && 'crs' in value) || ('dim' in value && 'values' in value)) add(path, true);
			for (const [key, item] of Object.entries(value)) walk(item, [...path, { key }]);
		}
	};
	for (const row of rows) for (const [column, value] of Object.entries(row)) walk(value, [{ key: column }]);
	return [...found.values()];
}

const literal = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/**
 * Cypher for nested lists of the types found along `path` from each item of
 * `list`. The engine's own type decides how each step is taken, because the same
 * place may hold a list, a map and a node in different rows; where a step does
 * not apply, it leads to nothing or NULL. Binding every value with a
 * comprehension keeps the text short, and keeps the planner from refusing
 * branches that are not taken.
 */
function typesOf(list: string, [step, ...rest]: Step[], depth = 0): string {
	const x = `x${depth}`;
	const is = (type: string) => `valueType(${x}) STARTS WITH '${type}'`;
	let types: string;
	if (step === undefined) {
		types = `CASE WHEN ${is('FLOAT')} AND toString(${x}) IN ['NaN', 'Infinity', '-Infinity'] THEN 'NONFINITE' ELSE valueType(${x}) END`;
	} else if (step === 'each') {
		types = typesOf(`CASE WHEN ${is('LIST')} THEN ${x} WHEN ${is('PATH')} THEN nodes(${x}) + relationships(${x}) ELSE [] END`, rest, depth + 1);
	} else {
		const key = literal(step.key);
		// What surrounds the properties of a node or relationship is always text and integers.
		const entity = `{kind: '', type: '', labels: [''], properties: properties(${x})}`;
		types = typesOf(`[CASE WHEN ${is('MAP')} THEN ${x}[${key}] WHEN ${is('NODE')} OR ${is('RELATIONSHIP')} THEN ${entity}[${key}] END]`, rest, depth + 1);
	}
	return `[${x} IN ${list} | ${types}]`;
}

/**
 * The read, as a subquery accepts it. A subquery wants a name for every result,
 * and the engine names one without `AS` by its own text, so that text is found
 * again after each RETURN and given itself as its name. A procedure call or SHOW
 * on its own has to name what it yields.
 */
export function named(cypher: string, columns: string[]): string {
	const text = cypher.replace(/[\s;]+$/, '');
	// A string, a quoted name, a comment, a word with what it is a property or label of, or one character.
	const token = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`[^`]*`|\/\/.*|\/\*[^]*?\*\/|(?:[.:$]\s*)?[\p{L}_][\p{L}\p{N}_]*|[^]/uy;
	const ends = /\s*(?:$|[,;]|(?:ORDER\s+BY|GROUP\s+BY|SKIP|OFFSET|LIMIT|UNION|NEXT|WHEN|ELSE)\b)/iy;
	const unnamed = [...columns].sort((a, b) => b.length - a.length);
	let out = '';
	let depth = 0;
	let returns = false;
	let yields = false;
	/** Within the results of a RETURN, and not its ORDER BY. */
	let results = false;
	for (let at = 0; at < text.length; ) {
		token.lastIndex = at;
		const [word] = token.exec(text)!;
		out += word;
		at += word.length;
		const keyword = word.toUpperCase();
		if (/^([([{]|CASE)$/.test(keyword)) depth += 1;
		else if (/^([)\]}]|END)$/.test(keyword)) depth = Math.max(0, depth - 1);
		if (depth > 0) continue;
		if (keyword === 'YIELD') yields = true;
		if (keyword === 'RETURN') returns = results = true;
		else if (/^(ORDER|GROUP|SKIP|OFFSET|LIMIT|UNION|NEXT|WHEN|ELSE)$/.test(keyword)) results = false;
		if (!results || (keyword !== 'RETURN' && word !== ',')) continue;
		const lead = /\s*(?:(?:DISTINCT|ALL)\s+)?/iy;
		lead.lastIndex = at;
		const space = lead.exec(text)![0];
		const column = unnamed.find((name) => {
			ends.lastIndex = at + space.length + name.length;
			return text.startsWith(name, at + space.length) && ends.test(text);
		});
		if (column === undefined) continue;
		// On a line of its own, because the text may end in a comment.
		out += `${space}${column}\nAS ${ident(column)}`;
		at += space.length + column.length;
	}
	if (returns) return out;
	return `${out}${yields ? '' : ` YIELD ${columns.map(ident).join(', ')}`} RETURN *`;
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
	execute: (cypher: string) => { json: string; columns: string[]; rows: Record<string, unknown>[] },
	refuse: (message: string) => Error
): string[] {
	const { json, columns, rows } = execute(cypher);
	const suspects = findSuspects(rows);
	if (suspects.length > 0) {
		const types = suspects.map(({ path: [column, ...path] }, i) => `collect(DISTINCT ${typesOf(`[${ident((column as { key: string }).key)}]`, path)}) AS t${i}`);
		const probe = `CALL () {\n${named(cypher, columns)}\n}\nRETURN ${types.join(', ')}`;
		let answer: Record<string, unknown>;
		try {
			answer = execute(probe).rows[0]!;
		} catch (err) {
			throw refuse(
				`cannot check the type of "${describe(suspects[0]!.path)}", so it cannot be carried to another store safely. ` +
					`The read has to work as a subquery, CALL () { … }, with every result named by AS. (${(err as Error).message})`
			);
		}
		suspects.forEach(({ path, isMap }, i) => {
			const seen = [answer[`t${i}`]].flat(Infinity) as string[];
			const words = seen.flatMap((type) => type.match(/[A-Z]+/g) ?? []);
			const lost = words.find((word) => !SAFE.has(word));
			if (lost || !words.includes(isMap ? 'MAP' : 'STRING')) {
				const culprits = [...new Set(seen)].filter((type) => !lost || type.includes(lost)).join(' or ') || 'unknown';
				const what = lost === 'NONFINITE' ? 'a FLOAT that is NaN or infinite' : `of type ${culprits}`;
				throw refuse(
					`"${describe(path)}" is ${what}, which cannot be carried to another store unchanged. Return it as text or parts (toString(x), p.x) and rebuild it in the write.`
				);
			}
		});
	}
	return rowTexts(json);
}
