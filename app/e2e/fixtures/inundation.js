// The inundation service in a page, for ../inundation.mjs and for
// ../../spikes/inundation.mjs: no page of the app uses it yet.

import { nativeLine, readGolden, sameBytes } from '../../../crates/wdm-inundation/js/golden.mjs';
import { terrain } from '../../../crates/wdm-inundation/js/terrain.mjs';
import { inundationService } from '../../src/lib/models/inundation';

const service = inundationService();
const request = ({ rows, cols, bounds, elevation, noData, sea }, neighbours) => ({
	rows,
	cols,
	bounds,
	neighbours,
	elevation: elevation.slice(),
	noData: noData.slice(),
	sea: sea.slice()
});

/** What the module in the worker answers for every grid of a golden file. */
async function answers(url) {
	const grids = readGolden(new Uint8Array(await (await fetch(url)).arrayBuffer()));
	const lines = [];
	const wrong = [];
	for (const grid of grids) {
		for (const neighbours of [4, 8]) {
			const window = await service.connect(request(grid, neighbours));
			const replies = [];
			for (const seaLevel of grid.seaLevels) replies.push(await window.flood(seaLevel, { depth: true }));
			const { levels, missingLandCells } = window;
			if (!sameBytes(levels, grid.levels[neighbours]) || missingLandCells !== grid.missingLandCells) wrong.push(`${grid.name}, ${neighbours}`);
			lines.push(nativeLine(grid, neighbours, { levels, depths: replies.map((r) => r.depth), flooded: replies }));
			await window.release();
		}
	}
	return { lines, wrong };
}

/** Sea levels one after the other, and the count of runs of the priority queue at each. */
async function slide(url) {
	const [grid] = readGolden(new Uint8Array(await (await fetch(url)).arrayBuffer()));
	const window = await service.connect(request(grid, 8));
	const replies = [];
	for (let seaLevel = 0; seaLevel <= 5; seaLevel += 0.5) {
		const { queueRuns, landCells, area } = await window.flood(seaLevel);
		replies.push({ queueRuns, landCells, area, compared: window.levels.filter((level, i) => grid.sea[i] === 0 && level <= seaLevel).length });
	}
	await window.release();
	return replies;
}

/** The code of the error for a grid without sea, or the value that came instead. */
const withoutSea = () =>
	service.connect({ rows: 1, cols: 2, elevation: new Float32Array(2), sea: new Uint8Array(2), neighbours: 4, bounds: { firstLatitude: 1, lastLatitude: 0, longitudeSpan: 1 } }).then(
		() => 'a result',
		(err) => err.code
	);

/** One measurement on made-up terrain. */
async function measure(kind, size, neighbours) {
	const bounds = { firstLatitude: 33, lastLatitude: 32, longitudeSpan: 1 };
	const grid = terrain(kind, size);
	const sent = performance.now();
	const window = await service.connect({ ...grid, neighbours, bounds });
	const connected = performance.now();
	const { memoryBytes, landCells } = await window.flood(1);
	const flooded = performance.now();
	let compared = 0;
	for (const level of window.levels) if (level <= 1) compared += 1;
	const end = performance.now();
	await window.release();
	return { module: window.milliseconds, roundTrip: connected - sent, flood: flooded - connected, compare: end - flooded, compared, memoryBytes, landCells };
}

globalThis.__inundation = { answers, slide, withoutSea, measure };
