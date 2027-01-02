// The bundle checker's rough street rule. The flood levels and water height are
// centimetres in the ground's datum. A piece closes at its first flooded sample.
export function roadAccess(arcs, levels, exits) {
	const forward = new Map();
	const reverse = new Map();
	const add = (graph, from, to, limit) => {
		if (!graph.has(from)) graph.set(from, []);
		graph.get(from).push([to, limit]);
	};
	const closes = arcs.map(({ a, b, car, cells }) => {
		// Unsampled stretches contribute no height, even when the whole piece
		// is unsampled. In that case its limit remains infinite.
		const limit = (cells ?? []).reduce((lowest, cell) => Math.min(lowest, levels[cell]), Infinity);
		if (car !== false) {
			add(forward, a, b, limit);
			add(reverse, b, a, limit);
		}
		return limit;
	});
	const reachable = (graph, water) => {
		const reached = new Set(exits);
		const queue = [...exits];
		while (queue.length) {
			for (const [next, limit] of graph.get(queue.pop()) ?? []) {
				if (limit > water && !reached.has(next)) {
					reached.add(next);
					queue.push(next);
				}
			}
		}
		return reached;
	};
	return (water) => ({
		driveIn: reachable(forward, water),
		// Walking backwards from outside finds every junction with a way out.
		driveOut: reachable(reverse, water),
		closedStreets: closes.filter((limit) => limit <= water).length
	});
}

// Keep the same door in both directions and at every height. The runner-up
// lets the checker show how sensitive a cut is to the choice of one junction.
export function hospitalDoors(hospitals, junctions, dryDriveIn) {
	return hospitals.map((h) => {
		const scale = Math.cos((h.lat * Math.PI) / 180);
		let door, alternate;
		for (const key of dryDriveIn) {
			const j = junctions.get(key);
			const distance = 111195 * Math.hypot((j.lon - h.lon) * scale, j.lat - h.lat);
			if (!door || distance < door.distance) {
				alternate = door;
				door = { key, distance };
			} else if (!alternate || distance < alternate.distance) {
				alternate = { key, distance };
			}
		}
		if (!door) throw new Error('no junction reachable from outside on dry roads');
		return { name: h.name, door, alternate };
	});
}
