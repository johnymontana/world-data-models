import { expect, test } from 'vitest';
import { rampColour, rampTexels } from '../globe/ramp';
import { appendLine, cellPoint, colour, DEPTH, labelPositions, shade, viewport } from './map';

const grid = { nlon: 4, nlat: 3, lon0: -80, lat0: 61, dlon: 1, dlat: -1 };

test('cell centres, outer edges and off-grid roads stay registered without longitude wrapping', () => {
	expect(cellPoint(grid, { lon: -80, lat: 61 })).toEqual({ x: 0.5, y: 0.5 });
	expect(cellPoint(grid, { lon: -76.5, lat: 58.5 })).toEqual({ x: 4, y: 3 });
	const segments: number[][] = [];
	const point = (...xy: number[]) => segments.push(xy);
	appendLine({ moveTo: point, lineTo: point }, grid, 'LINESTRING (-81 61, -79 60, -77 59)');
	expect(segments).toEqual([[-0.5, 0.5], [1.5, 1.5], [3.5, 2.5]]);
	expect(() => appendLine({ moveTo: point, lineTo: point }, grid, 'LINESTRING (-80 61, bad)')).toThrow('Invalid road');
});

test('the frame includes the outside junction and preserves local aspect and cell placement', () => {
	const start = { lon: -80.75, lat: 61.75 };
	const { dx, dy, x0, y0, project } = viewport(grid, start, 480);
	expect(dx / dy).toBeCloseTo(Math.cos(Math.PI / 3), 14);
	const first = project({ lon: -80, lat: 61 });
	expect(first.x).toBeCloseTo(x0 + dx / 2, 12);
	expect(first.y).toBeCloseTo(y0 + dy / 2, 12);
	expect(project(start).x).toBeGreaterThan(10);
	expect(project(start).y).toBeGreaterThan(10);
});

test('zero depth is flooded, while dry land, sea and other water each have their own colour', () => {
	const cells = new Uint32Array(7);
	shade(cells, Uint8Array.of(0, 1, 2, 0, 0, 0, 0), Float32Array.of(NaN, NaN, NaN, 0, 1, 3, 4));
	expect(new Set(cells).size).toBe(6);
	const bytes = new Uint8Array(cells.buffer);
	expect(bytes.slice(0, 12)).toEqual(rampTexels([colour.land, colour.sea, colour.inland], 3));
	for (const [index, position] of [0, 1 / 3, 1, 1].entries()) {
		const offset = (3 + index) * 4;
		expect([...bytes.slice(offset, offset + 4)]).toEqual([...rampColour(DEPTH.stops, position), 255]);
	}
	expect(() => shade(cells, new Uint8Array(6), new Float32Array(7))).toThrow('sizes differ');
});

test('nearby hospitals keep distinct labels clear of their locations and the start', () => {
	const points = [{ x: 95, y: 123 }, { x: 96, y: 124 }, { x: 97, y: 124 }];
	const start = { x: 112, y: 107 };
	const labels = labelPositions(points, start, 300, 280);
	expect(labels).toHaveLength(points.length);
	for (const [i, label] of labels.entries()) {
		const distance = ({ x, y }: typeof label) => Math.hypot(label.x - x, label.y - y);
		expect(distance(start)).toBeGreaterThanOrEqual(23);
		expect(Math.min(...points.map(distance))).toBeGreaterThanOrEqual(16);
		for (const other of labels.slice(i + 1)) expect(distance(other)).toBeGreaterThanOrEqual(24);
	}
});
