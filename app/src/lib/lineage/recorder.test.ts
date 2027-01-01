import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewRun, RecordedRun } from '../session/run-registry';
import { Recorder, SETTLED_AFTER } from './recorder';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const run = (value: number) => ({ inputs: { value } }) as unknown as NewRun;

/** A registry whose search takes 100 ms, and that asks before it writes, as the real one does. */
function setup(fail = false) {
	const written: number[] = [];
	const recorder = new Recorder({
		recordOnce: async (r, wanted = () => true) => {
			await new Promise((resolve) => setTimeout(resolve, 100));
			if (fail) throw new Error('the disk is full');
			if (!wanted()) return null;
			written.push((r.inputs as { value: number }).value);
			return { ...r, id: `run ${written.length}` } as RecordedRun;
		}
	});
	return { recorder, written, id: () => recorder.recording.get().record?.id };
}

test('a slider through 20 values records the last one only, once it has rested', async () => {
	const { recorder, written, id } = setup();
	for (let value = 1; value <= 20; value += 1) {
		recorder.hold();
		await vi.advanceTimersByTimeAsync(SETTLED_AFTER / 2);
		recorder.settle(run(value));
		await vi.advanceTimersByTimeAsync(SETTLED_AFTER / 2);
	}
	expect(written).toEqual([]);
	await vi.advanceTimersByTimeAsync(SETTLED_AFTER + 100);
	expect(written).toEqual([20]);
	expect(id()).toBe('run 1');
});

test('an input that changes while the registry is searched is not recorded', async () => {
	const { recorder, written, id } = setup();
	recorder.settle(run(1), 0);
	await vi.advanceTimersByTimeAsync(50);
	recorder.hold();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(written).toEqual([]);
	expect(id()).toBeUndefined();
});

test('the record stays while a new result is awaited, and goes when that is on screen', async () => {
	const { recorder, id } = setup();
	recorder.settle(run(1), 0);
	await vi.advanceTimersByTimeAsync(100);
	recorder.hold();
	expect(id()).toBe('run 1');
	recorder.settle(run(2));
	expect(id()).toBeUndefined();
	await vi.advanceTimersByTimeAsync(SETTLED_AFTER + 100);
	expect(id()).toBe('run 2');
});

test('a registry that refuses says why', async () => {
	const { recorder } = setup(true);
	recorder.settle(run(1), 0);
	await vi.advanceTimersByTimeAsync(100);
	expect(recorder.recording.get()).toEqual({ record: null, error: 'the disk is full' });
});
