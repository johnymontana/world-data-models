// Program version 1. The layout and stack operations are in crates/wdm-sd/README.md.
import type { SystemGraph, SystemVariable } from './types';

const op = {
	literal: 1, load: 2, dt: 4, add: 5, sub: 6, mul: 7, div: 8,
	min: 9, max: 10, switch: 11, lookup: 12, write: 13
};
const binary = new Map<string, [precedence: number, opcode: number]>([
	['+', [1, op.add]], ['-', [1, op.sub]], ['*', [2, op.mul]], ['/', [2, op.div]]
]);
const identifier = /^[a-z][a-z0-9_]*$/;
const decimal = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const literal = new RegExp(`^-?${decimal.source}$`);
// Keep every non-space character, including invalid ones, for the parser to reject.
const token = new RegExp(`${decimal.source}|[a-z][a-z0-9_]*|\\S`, 'g');

interface Expression {
	code: number[];
	inputs: Set<string>;
}

function parse(
	name: string,
	text: string,
	registers: Map<string, number>,
	tables: Map<string, number[]>
): Expression {
	const tokens = text.match(token) ?? [];
	let pos = 0;
	const code: number[] = [];
	const inputs = new Set<string>();
	function expect(value: string) {
		if (tokens[pos++] !== value) throw new Error(`${name}: expected '${value}' in ${text}`);
	}

	// Precedence climbing emits postfix instructions as each expression closes.
	function expression(precedence = 0, depth = 0) {
		if (depth > 128) throw new Error(`${name}: expression too deeply nested`);
		const head = tokens[pos++];
		if (!head) throw new Error(`${name}: expected an expression in ${text}`);
		if (head === '(') {
			expression(0, depth + 1);
			expect(')');
		} else if (head === '-') {
			code.push(op.literal, -1);
			expression(3, depth + 1);
			code.push(op.mul);
		} else if (literal.test(head)) {
			if (!Number.isFinite(Number(head))) throw new Error(`${name}: non-finite literal ${head}`);
			code.push(op.literal, Number(head));
		} else if (tokens[pos] === '(') {
			pos++;
			if (head === 'lookup') {
				const table = tokens[pos++];
				const points = table && tables.get(table);
				if (!table || !points) throw new Error(`${name}: expected a lookup table, got ${table}`);
				inputs.add(table);
				expect(',');
				expression(0, depth + 1);
				code.push(op.lookup);
				for (const word of points) code.push(word);
			} else {
				if (head !== 'min' && head !== 'max' && head !== 'switch') throw new Error(`${name}: unknown function ${head}`);
				expression(0, depth + 1);
				expect(',');
				expression(0, depth + 1);
				if (head === 'switch') {
					expect(',');
					expression(0, depth + 1);
				}
				code.push(op[head]);
			}
			expect(')');
		} else {
			const id = registers.get(head);
			if (id === undefined) throw new Error(`${name}: expected a scalar variable, got ${head}`);
			inputs.add(head);
			code.push(op.load, id);
		}
		while (true) {
			const next = binary.get(tokens[pos] ?? '');
			if (!next || next[0] <= precedence) break;
			pos++;
			expression(next[0], depth + 1);
			code.push(next[1]);
		}
	}
	expression();
	if (pos !== tokens.length) throw new Error(`${name}: unexpected '${tokens[pos]}' in ${text}`);
	return { code, inputs };
}

function tablePoints(v: SystemVariable): number[] {
	const { x, y } = v;
	if (v.initial || v.equation || !Array.isArray(x) || !Array.isArray(y) || x.length !== y.length || x.length < 2) {
		throw new Error(`${v.name}: expected a table with pairs of points and no equations`);
	}
	const points = [x.length];
	for (let i = 0; i < x.length; i++) {
		if (!Number.isFinite(x[i]) || !Number.isFinite(y[i]) || (i && x[i]! <= x[i - 1]!)) {
			throw new Error(`${v.name}: expected finite points with increasing x`);
		}
		points.push(x[i]!, y[i]!);
	}
	return points;
}

function compare(name: string, kind: string, expected: Set<string>, actual: Set<string>) {
	for (const value of expected) {
		if (!actual.has(value)) throw new Error(`${name}: missing ${kind} for ${value}`);
	}
	for (const value of actual) {
		if (!expected.has(value)) throw new Error(`${name}: unexpected ${kind} for ${value}`);
	}
}

// Derivatives are signed sums only. Check the sign as well as the flow name.
function signedFlows(v: SystemVariable): Set<string> {
	const terms = v.equation.match(token) ?? [];
	const flows = new Set<string>();
	let i = 0;
	do {
		let sign = '+';
		if (terms[i] === '-' || terms[i] === '+') sign = terms[i++]!;
		else if (i > 0) throw new Error(`${v.name}: expected a signed sum of flows`);
		const name = terms[i++];
		if (!name || !identifier.test(name) || flows.has('+' + name) || flows.has('-' + name)) {
			throw new Error(`${v.name}: expected distinct flow names`);
		}
		flows.add(sign + name);
	} while (i < terms.length);
	return flows;
}

// The initial order includes stocks. Later the stocks are known when we
// evaluate flows and auxiliaries. Tables have no register in either pass.
function order(expressions: Map<string, Expression>, registers: Map<string, number>): number[] {
	const result: number[] = [];
	const done = new Set<string>();
	const path: string[] = [];
	function visit(name: string) {
		const expr = expressions.get(name);
		if (!expr || done.has(name)) return;
		const cycle = path.indexOf(name);
		if (cycle >= 0) throw new Error(`dependency loop: ${[...path.slice(cycle), name].join(' -> ')}`);
		path.push(name);
		for (const input of expr.inputs) visit(input);
		path.pop();
		done.add(name);
		for (const word of expr.code) result.push(word);
		result.push(op.write, registers.get(name)!);
	}
	for (const name of registers.keys()) visit(name);
	return result;
}

function indexGraph({ model, variables, edges }: SystemGraph) {
	const { start, stop, step } = model;
	const count = (stop - start) / step;
	if (typeof model.key !== 'string' || !model.key || model.method !== 'Euler' || model.time_unit !== 'year' ||
		![start, stop, step, count].every(Number.isFinite) || step <= 0 || stop < start ||
		Math.abs(count - Math.round(count)) > 1e-9 || (stop > start && Math.round(count) === 0)) {
		throw new Error('Expected an Euler model on a fixed year grid');
	}

	const byName = new Map<string, SystemVariable>();
	const byKey = new Map<string, SystemVariable>();
	const tables = new Map<string, number[]>();
	const influences = new Map<string, Set<string>>();
	const flows = new Map<string, Set<string>>();
	for (const v of variables) {
		if (typeof v.name !== 'string' || !identifier.test(v.name) || v.key !== `${model.key}/${v.name}` || byName.has(v.name)) {
			throw new Error(`Invalid or duplicate variable ${v.name} (${v.key})`);
		}
		if (!['stock', 'flow', 'auxiliary', 'constant', 'table'].includes(v.kind) ||
			typeof v.equation !== 'string' || typeof v.initial !== 'string' || typeof v.lever !== 'boolean') {
			throw new Error(`${v.name}: invalid variable`);
		}
		if (v.kind === 'table') tables.set(v.name, tablePoints(v));
		if (v.kind === 'constant' && (!literal.test(v.equation.trim()) || (v.initial && !literal.test(v.initial.trim())))) {
			throw new Error(`${v.name}: expected a numeric constant`);
		}
		if (v.lever) {
			const defaults = [v.equation, v.initial || v.equation].map(Number);
			if (v.kind !== 'constant' || !Number.isFinite(v.min) || !Number.isFinite(v.max) ||
				defaults.some((value) => value < v.min! || value > v.max!)) {
				throw new Error(`${v.name}: invalid lever or bounds`);
			}
		}
		byName.set(v.name, v);
		byKey.set(v.key, v);
		influences.set(v.name, new Set());
		flows.set(v.name, new Set());
	}
	const members = new Set<string>();
	for (const { from, to, type } of edges) {
		const a = byKey.get(from);
		if (a && type === 'PART_OF' && to === model.key) {
			if (members.has(a.name)) throw new Error(`${a.name}: duplicate PART_OF`);
			members.add(a.name);
			continue;
		}
		const b = byKey.get(to);
		if (!a || !b || type === 'PART_OF') throw new Error(`Dangling ${type} from ${from} to ${to}`);
		if (type === 'INFLUENCES') {
			const inputs = influences.get(b.name)!;
			if (inputs.has(a.name)) throw new Error(`${b.name}: duplicate INFLUENCES from ${a.name}`);
			inputs.add(a.name);
		} else if (type === 'FILLS' || type === 'DRAINS') {
			if (a.kind !== 'flow' || b.kind !== 'stock') throw new Error(`${from} ${type} ${to}: expected a flow and a stock`);
			const terms = flows.get(b.name)!;
			const term = (type === 'FILLS' ? '+' : '-') + a.name;
			if (terms.has(term)) throw new Error(`${b.name}: duplicate ${type} from ${a.name}`);
			terms.add(term);
		} else throw new Error(`Unknown relationship ${type}`);
	}
	for (const { name, kind } of variables) {
		if (!members.has(name)) throw new Error(`${name}: missing PART_OF`);
		if (kind === 'table') compare(name, 'INFLUENCES', new Set(), influences.get(name)!);
	}
	return { byName, tables, influences, flows };
}

/** Compile in a stable register order independent of store row order. */
export function compile(graph: SystemGraph, levers: Record<string, number> = {}): { program: Float64Array; names: string[] } {
	const { byName, tables, influences, flows } = indexGraph(graph);
	const { start, stop, step } = graph.model;
	const names = [...byName.keys()].filter((name) => !tables.has(name)).sort();
	if (!names.length) throw new Error('Expected scalar variables');
	const registers = new Map(names.map((name, i) => [name, i]));
	const overrides = new Map(Object.entries(levers));
	for (const [name, value] of overrides) {
		const v = byName.get(name);
		if (!v?.lever || !Number.isFinite(value) || value < v.min! || value > v.max!) {
			throw new Error(`${name}: unknown lever or value out of bounds`);
		}
	}

	const init = new Map<string, Expression>();
	const aux = new Map<string, Expression>();
	const update: number[] = [];
	for (const [name, id] of registers) {
		const v = byName.get(name)!;
		if (v.kind === 'stock' && !v.initial) throw new Error(`${name}: stock needs an initial value`);
		const expr = parse(name, v.equation, registers, tables);
		const first = v.initial ? parse(name, v.initial, registers, tables) : expr;
		compare(name, 'INFLUENCES', new Set([...first.inputs, ...expr.inputs]), influences.get(name)!);
		const value = overrides.get(name);
		if (value !== undefined) expr.code = first.code = [op.literal, value];
		init.set(name, first);
		if (v.kind === 'stock') {
			compare(name, 'FILLS/DRAINS', signedFlows(v), flows.get(name)!);
			// Forward Euler. The interpreter reads every stock from the same row.
			update.push(op.load, id, op.dt);
			for (const word of expr.code) update.push(word);
			update.push(op.mul, op.add, op.write, id);
		} else {
			// Order the whole influence graph between stocks. A loop can cross
			// the initial and recurring equations even if each alone is acyclic.
			aux.set(name, { code: expr.code, inputs: influences.get(name)! });
		}
	}
	const initial = order(init, registers);
	const recurring = order(aux, registers);
	const header = [1, start, stop, step, names.length, initial.length, recurring.length, update.length];
	const program = Float64Array.from([...header, ...initial, ...recurring, ...update]);
	return { program, names };
}
