import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForState } from './wait.mjs';

// Keep the reads asynchronous. Stand in for a browser frame with one turn of the event loop.
const pageFor = (read) => ({
	evaluate: (fn, arg) => fn === read ? read(arg) : new Promise((resolve) => setImmediate(resolve))
});

test('an async false result waits for the next observation', async () => {
	let reads = 0;
	const read = async (id) => {
		assert.equal(id, 'run-id');
		return ++reads === 2;
	};
	await waitForState(pageFor(read), 'storage', read, { arg: 'run-id' });
	assert.equal(reads, 2);
});

test('a failed read rejects with the original error', async () => {
	const error = new Error('lock query failed');
	let reads = 0;
	const read = async () => {
		if (++reads === 1) return false;
		throw error;
	};
	await assert.rejects(waitForState(pageFor(read), 'release', read), (err) => err === error);
	assert.equal(reads, 2);
});

for (const [state, read] of [['false', async () => false], ['pending', () => new Promise(() => {})]]) {
	test(`a read that stays ${state} reports the missing state at the deadline`, async () => {
		await assert.rejects(waitForState(pageFor(read), 'release', read, { timeout: 20 }), /Timed out after 20 ms waiting for release/);
	});
}
