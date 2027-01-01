import assert from 'node:assert/strict';
import test from 'node:test';
import { hospitalDoors, roadAccess } from './coast_access.mjs';

test('a one-way loop can lose the drive out before the drive in', () => {
	const access = roadAccess([
		{ a: 'exit', b: 'approach', cells: [0] },
		{ a: 'approach', b: 'door', cells: [1] },
		{ a: 'door', b: 'return', cells: [2, 1], why: ['water'] },
		{ a: 'return', b: 'exit', cells: [0] },
		{ a: 'door', b: 'exit', cells: [0], car: false }
	], [50, 30, 10], ['exit']);
	assert.equal(access(9.9).driveOut.has('door'), true);
	const atLimit = access(10);
	assert.equal(atLimit.closedStreets, 1);
	assert.equal(atLimit.driveIn.has('door'), true);
	assert.equal(atLimit.driveOut.has('door'), false);
	assert.equal(atLimit.driveOut.has('return'), true);
	assert.equal(atLimit.driveIn.has('return'), false);
	assert.equal(access(30).driveIn.has('door'), false);
});

test('unsampled water and outside stretches never close, even across different exits', () => {
	const access = roadAccess([
		{ a: 'west', b: 'door', cells: null, why: ['water'] },
		{ a: 'door', b: 'east', cells: [], why: ['outside'] }
	], [], ['west', 'east']);
	const high = access(999);
	assert.equal(high.closedStreets, 0);
	assert.equal(high.driveIn.has('door'), true);
	assert.equal(high.driveOut.has('door'), true);
});

test('the door and its runner-up are the nearest junctions reachable on the dry drive in', () => {
	const junctions = new Map([
		['isolated', { lon: 0, lat: 0 }],
		['far', { lon: 0, lat: 0.003 }],
		['other', { lon: 0.002, lat: 0 }],
		['door', { lon: 0, lat: 0.001 }]
	]);
	const hospitals = [{ name: 'hospital', lon: 0, lat: 0 }];
	const [choice] = hospitalDoors(hospitals, junctions, new Set(['far', 'other', 'door']));
	assert.equal(choice.door.key, 'door');
	assert.equal(Math.round(choice.door.distance), 111);
	assert.equal(choice.alternate.key, 'other');
	assert.throws(() => hospitalDoors(hospitals, junctions, new Set()), /no junction/);
});
