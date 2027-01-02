import { expect, test } from 'vitest';
import { network, street, type Segment } from './network';

function edge(a: string, b: string, length: number, cells: number[], car = true): Segment {
	return { a, b, key: a + b, length, cells, car, geom: '', name: null, missing: cells.length ? null : ['bridge'], flags: null };
}

test('the first connected ground sample closes its direction, including at equality', () => {
	const levels = Float32Array.of(720, 70, 300);
	const arc = edge('a', 'b', 20, [0, 1, 2]);
	expect(street(arc, levels).limit).toBe(70);
	expect(street({ ...arc, missing: ['bridge'] }, levels)).toMatchObject({ kind: 'bridge', limit: 70 });
	expect(street({ ...arc, cells: null, missing: ['tunnel'] }, levels)).toMatchObject({ kind: 'tunnel', limit: Infinity });
	expect(() => street({ ...arc, cells: [3] }, levels)).toThrow('Invalid road sample');
	expect(() => street({ ...arc, cells: null }, levels)).toThrow('No sample');
});

test('a detour, a one-way cut and a reopening use the same door and start', () => {
	const nodes = [
		{ key: 'a', lon: -0.01, lat: 1 },
		{ key: 'b', lon: 0.5, lat: 1 },
		{ key: 'c', lon: 1, lat: 1 },
		{ key: 'd', lon: 1.01, lat: 1 }
	];
	const { endpoints, access } = network({
		nodes, box: [0, 0, 2, 2], levels: Float32Array.of(-100, 200, 550, Infinity),
		hospitals: [{ name: 'Test', key: 'h', lon: 1.01, lat: 1 }],
		arcs: [
			edge('a', 'c', 10, [0]), edge('c', 'a', 11, [2]),
			edge('a', 'b', 7, []), edge('b', 'c', 5, [1]),
			edge('a', 'd', 1, [3], false), edge('d', 'c', 1, [3])
		]
	});
	// d lies closer but cannot be reached by car.
	expect(endpoints.hospitals[0]?.door).toBe('c');
	const dry = access(0, -101);
	expect(dry).toEqual({ closed: [], inbound: [10], outbound: [11] });
	expect(access(0, -100)).toEqual({ closed: [0], inbound: [12], outbound: [11] });
	expect(access(0, 200)).toEqual({ closed: [0, 3], inbound: [null], outbound: [11] });
	expect(access(0, 550)).toEqual({ closed: [0, 1, 3], inbound: [null], outbound: [null] });
	expect(access(0, -101)).toEqual(dry);
});
