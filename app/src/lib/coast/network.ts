// Each road record represents one direction between junctions. The place
// bundle samples ground-level stretches only. In particular a bridge does not
// close at the height of the river bed.
import type { Point, Road } from './map';

export interface Junction extends Point {
	key: string;
}
export interface Hospital extends Junction {
	name: string;
}
export interface Segment {
	key: string;
	name: string | null;
	a: string;
	b: string;
	geom: string;
	length: number;
	car: boolean | null;
	cells: number[] | null;
	missing: string[] | null;
	flags: string[] | null;
}
export interface Street extends Road {
	key: string;
	name: string;
}

export interface NetworkInput {
	nodes: Junction[];
	hospitals: Hospital[];
	arcs: Segment[];
	box: number[];
	levels: Float32Array;
}

export interface Endpoints {
	hospitals: (Hospital & { door: string; offset: number })[];
	starts: (Junction & { label: string })[];
	roads: Street[];
}
export interface Access {
	inbound: (number | null)[];
	outbound: (number | null)[];
	closed: number[];
}

interface Edge {
	to: number;
	length: number;
	limit: number;
}

export function street(segment: Segment, levels: Float32Array): Street {
	const { key, name, geom, cells, missing, flags } = segment;
	if (!cells?.length && !missing?.length) throw new Error(`No sample or explanation for ${key}`);
	let limit = Infinity;
	for (const cell of cells ?? []) {
		const level = levels[cell];
		if (level === undefined || Number.isNaN(level) || level === -Infinity) throw new Error(`Invalid road sample on ${key}`);
		limit = Math.min(limit, level);
	}
	const marked = (type: string) => missing?.includes(type) || flags?.includes('is_' + type);
	return { key, name: name || 'Unnamed street', geom, limit, kind: marked('bridge') ? 'bridge' : marked('tunnel') ? 'tunnel' : 'street' };
}

/** Dry connectivity, starting at one or many junctions. */
function reachable(graph: Edge[][], origins: number[]) {
	const queue = origins.slice();
	const seen = new Set(queue);
	for (const at of queue) {
		for (const { to } of graph[at]!) {
			if (!seen.has(to)) {
				seen.add(to);
				queue.push(to);
			}
		}
	}
	return seen;
}

// The 0.6 spatial router's close(x,y) snaps to the nearest street and
// closes both directions. That can close a dry parallel arc. For flooding
// run Dijkstra on the individual directed lengths, masked by their own
// connection levels. Compare the dry result with the router at setup.
function distances(graph: Edge[][], from: number, doors: number[], water: number) {
	const best = new Float64Array(graph.length).fill(Infinity);
	const remaining = new Set(doors);
	const heap = [{ at: from, distance: 0 }];
	best[from] = 0;
	while (heap.length && remaining.size) {
		const { at, distance } = heap[0]!;
		const tail = heap.pop()!;
		if (heap.length) {
			let i = 0;
			while (2 * i + 1 < heap.length) {
				let child = 2 * i + 1;
				if (child + 1 < heap.length && heap[child + 1]!.distance < heap[child]!.distance) child++;
				if (tail.distance <= heap[child]!.distance) break;
				heap[i] = heap[child]!;
				i = child;
			}
			heap[i] = tail;
		}
		if (distance > best[at]!) continue;
		remaining.delete(at);
		for (const edge of graph[at]!) {
			if (edge.limit <= water) continue;
			const next = distance + edge.length;
			if (next >= best[edge.to]!) continue;
			best[edge.to] = next;
			let i = heap.length;
			while (i > 0) {
				const parent = (i - 1) >> 1;
				if (heap[parent]!.distance <= next) break;
				heap[i] = heap[parent]!;
				i = parent;
			}
			heap[i] = { at: edge.to, distance: next };
		}
	}
	return doors.map((i) => Number.isFinite(best[i]) ? best[i]! : null);
}

export function network({ nodes, arcs, levels, hospitals, box }: NetworkInput) {
	const index = new Map(nodes.map(({ key }, i) => [key, i]));
	if (nodes.length !== index.size || new Set(arcs.map((a) => a.key)).size !== arcs.length) {
		throw new Error('Repeated junction or road key');
	}
	const forward: Edge[][] = nodes.map(() => []);
	const reverse: Edge[][] = nodes.map(() => []);
	const roads = arcs.map((arc) => {
		const road = street(arc, levels);
		const a = index.get(arc.a);
		const b = index.get(arc.b);
		const { length } = arc;
		if (a === undefined || b === undefined || !Number.isFinite(length) || length < 0) throw new Error(`Invalid street ${arc.key}`);
		if (arc.car !== false) {
			forward[a]!.push({ to: b, length, limit: road.limit });
			reverse[b]!.push({ to: a, length, limit: road.limit });
		}
		return road;
	});

	const [west, south, east, north] = box as [number, number, number, number];
	const exterior = nodes.flatMap(({ lon, lat }, i) => lon < west || lon > east || lat < south || lat > north ? [i] : []);
	// Same local distance approximation and door convention as the pack check.
	function closest(indices: Iterable<number>, { lat, lon }: Point) {
		const scale = Math.cos(lat * Math.PI / 180);
		let offset = Infinity;
		let chosen: Junction | undefined;
		for (const i of indices) {
			const item = nodes[i]!;
			const distance = 111195 * Math.hypot((item.lon - lon) * scale, item.lat - lat);
			if (distance < offset || (distance === offset && chosen && item.key < chosen.key)) {
				offset = distance;
				chosen = item;
			}
		}
		if (!chosen) throw new Error('No suitable approach junction in this area');
		return { chosen, offset };
	}
	const connected = reachable(forward, exterior);
	const destinations = hospitals.map((h) => {
		const { chosen, offset } = closest(connected, h);
		return { ...h, door: chosen.key, offset };
	});
	const doors = destinations.map((h) => index.get(h.door)!);
	let candidates = exterior;
	for (const door of doors) {
		const incoming = reachable(reverse, [door]);
		candidates = candidates.filter((i) => incoming.has(i));
	}
	const starts = [
		{ label: 'Northwest', lon: west, lat: north }, { label: 'Northeast', lon: east, lat: north },
		{ label: 'Southwest', lon: west, lat: south }, { label: 'Southeast', lon: east, lat: south }
	].map((corner) => ({ label: corner.label, ...closest(candidates, corner).chosen }));
	const endpoints: Endpoints = { starts, hospitals: destinations, roads };
	function access(start: number, water: number): Access {
		const from = index.get(starts[start]!.key)!;
		// From the same start on the reverse graph gives the drive back.
		const closed: number[] = [];
		for (const [i, road] of roads.entries()) if (road.limit <= water) closed.push(i);
		return { closed, inbound: distances(forward, from, doors, water), outbound: distances(reverse, from, doors, water) };
	}
	return { endpoints, access };
}
