import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { instantiate } from '../../../../../crates/wdm-sd/js/wdm-sd.mjs';
import { compile } from './compiler';
import type { SystemEdge, SystemGraph, SystemVariable } from './types';

function variable(name: string, kind: SystemVariable['kind'], equation: string, initial = ''): SystemVariable {
	return {
		key: 'test/' + name, name, label: name, kind, equation, initial,
		unit: '1', sector: 'test', lever: false, description: name, locator: 'test'
	};
}

function edge(from: string, to: string, type: SystemEdge['type'] = 'INFLUENCES'): SystemEdge {
	return { type, from: 'test/' + from, to: 'test/' + to };
}

function graph(variables: SystemVariable[], edges: SystemEdge[] = []): SystemGraph {
	return {
		model: {
			key: 'test', name: 'Test', version: '1', method: 'Euler', time_unit: 'year',
			start: 0, stop: 1.5, step: 0.5
		},
		variables,
		edges: [...edges, ...variables.map((v): SystemEdge => ({ type: 'PART_OF', from: v.key, to: 'test' }))]
	};
}

// One flow transfers matter between stocks. The first row uses a different
// equation from later rows, so both dependency orders matter.
function transfer() {
	return graph([
		variable('b', 'stock', 'drain', '0'),
		variable('a', 'stock', '-drain', 'seed'),
		variable('drain', 'flow', 'switch(min(max(0, lookup(rate_table, a)), 2), 1, .5)', 'seed / 2'),
		{ ...variable('rate_table', 'table', ''), x: [0, 4], y: [0, 2] },
		{ ...variable('seed', 'constant', '4e0'), lever: true, min: 0, max: 8 }
	], [
		edge('drain', 'b', 'FILLS'), edge('drain', 'a', 'DRAINS'),
		edge('drain', 'a'), edge('drain', 'b'), edge('seed', 'a'),
		edge('seed', 'drain'), edge('a', 'drain'), edge('rate_table', 'drain')
	]);
}

test('the program runs in dependency order and uses one Euler step per row', async () => {
	const sd = await instantiate(readFileSync('src/lib/models/wasm/wdm-sd.wasm'));
	const input = transfer();
	const { program, names } = compile(input);
	expect(names).toEqual(['a', 'b', 'drain', 'seed']);
	const result = sd.run(program);
	const edited = sd.run(compile(input, { seed: 8 }).program);
	expect(Array.from(edited.slice(0, 8))).toEqual([8, 0, 4, 8, 6, 2, 2, 8]);
	expect(Array.from(result)).toEqual([
		4, 0, 2, 4,
		3, 1, 1.5, 4,
		2.25, 1.75, 1, 4,
		1.75, 2.25, 1, 4
	]);
	input.variables.reverse();
	input.edges.reverse();
	expect(compile(input)).toEqual({ program, names });
});

test('arithmetic is left associative with unary minus, grouping and decimal exponents', async () => {
	const sd = await instantiate(readFileSync('src/lib/models/wasm/wdm-sd.wasm'));
	const equation = '.5e+1 - -2 + 3 * (10 / 2 / 5) - 1 - 3';
	const { program } = compile(graph([variable('x', 'auxiliary', equation)]));
	expect(() => sd.run(program.subarray(0, 12))).toThrow('truncated');
	expect(Array.from(sd.run(program))).toEqual([6, 6, 6, 6]);
});

test.each([true, false])('a loop names its members (in the initial order = %s)', (initial) => {
	const link = (a: string, b: string) => variable(a, 'auxiliary', initial ? '1' : b, initial ? b : '1');
	const input = graph([link('a', 'b'), link('b', 'a')], [edge('a', 'b'), edge('b', 'a')]);
	expect(() => compile(input)).toThrow('a -> b -> a');
});

test('incoming edges must cover both equations, including table and stock dependencies', () => {
	const input = transfer();
	for (const removed of input.edges.filter((e) => e.type === 'INFLUENCES')) {
		const incomplete = { ...input, edges: input.edges.filter((e) => e !== removed) };
		expect(() => compile(incomplete)).toThrow(`${removed.to.slice(5)}: missing INFLUENCES for ${removed.from.slice(5)}`);
	}
	input.edges.push(edge('b', 'a'));
	expect(() => compile(input)).toThrow('a: unexpected INFLUENCES for b');
});

test('the sign and type of each flow must agree with its stock relationship', () => {
	const wrongSign = transfer();
	wrongSign.edges[0]!.type = 'DRAINS';
	expect(() => compile(wrongSign)).toThrow('b: missing FILLS/DRAINS for +drain');
	const wrongKind = transfer();
	wrongKind.variables[2]!.kind = 'auxiliary';
	expect(() => compile(wrongKind)).toThrow('expected a flow and a stock');
	for (const expression of ['drain * 2', 'drain + drain', 'drain / drain']) {
		const input = transfer();
		input.variables[0]!.equation = expression;
		expect(() => compile(input)).toThrow('b:');
	}
});

test('rejects dangling or repeated edges, missing membership and bad variable names', () => {
	const input = transfer();
	input.edges.push(edge('missing', 'b'));
	expect(() => compile(input)).toThrow('Dangling');
	input.edges.pop();
	input.edges.push(input.edges[0]!);
	expect(() => compile(input)).toThrow('duplicate FILLS');
	input.edges.pop();
	input.edges.pop();
	expect(() => compile(input)).toThrow('seed: missing PART_OF');
	expect(() => compile(graph([variable('a.b', 'constant', '1')]))).toThrow('a.b');
});

test('only bounded constants may be changed', () => {
	const cases: Record<string, number>[] = [{ a: 1 }, { missing: 0 }, { seed: NaN }, { seed: 9 }, { seed: -1 }];
	for (const levers of cases) {
		expect(() => compile(transfer(), levers)).toThrow(/lever/);
	}
	const input = transfer();
	input.variables[4]!.max = Infinity;
	expect(() => compile(input)).toThrow('seed: invalid lever');
	input.variables[4]!.max = 8;
	input.variables[2]!.lever = true;
	expect(() => compile(input)).toThrow('drain: invalid lever');
});

test('refuses malformed tables, ambiguous constants and stock initialisation', () => {
	const input = transfer();
	input.variables[3]!.x = [1, 1];
	expect(() => compile(input)).toThrow('rate_table');
	input.variables[3]!.x = [0, 1];
	input.variables[4]!.equation = '1 + 3';
	expect(() => compile(input)).toThrow('numeric constant');
	input.variables[4]!.equation = '4';
	input.variables[0]!.initial = '';
	expect(() => compile(input)).toThrow('stock needs an initial value');
});

test.each(['', '1 @ 2', '1 2', '1e500', 'x.foo', 'x()', 'min(1)', 'switch(1,2)', 'lookup(x,1)', '(1', '1)'])(
	'rejects expressions outside the closed grammar (%s)', (equation) => {
		expect(() => compile(graph([variable('x', 'auxiliary', equation)]))).toThrow('x:');
	}
);

test('a stock-free influence loop across initial and later equations names both variables', () => {
	const input = graph([
		variable('a', 'auxiliary', '1', 'b'),
		variable('b', 'auxiliary', 'a', '1')
	], [edge('a', 'b'), edge('b', 'a')]);
	expect(() => compile(input)).toThrow('a -> b -> a');
});
