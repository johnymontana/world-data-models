import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { latest } from './latest';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A job that takes `ms` and does not listen to its signal, like a result already on its way. */
const takes = (ms: number, value: string) => () => new Promise<string>((resolve) => setTimeout(() => resolve(value), ms));

function recorder() {
	const seen: string[] = [];
	return { seen, runs: latest<string>(200, { done: (v) => void seen.push(v), failed: (err) => void seen.push(`failed: ${(err as Error).message}`) }) };
}

test('a result that arrives while the next input is still settling is dropped', async () => {
	const { seen, runs } = recorder();
	runs.start(takes(1000, 'old'));
	// The old run ends at 1200 ms, between the new input at 1100 and its start at 1300.
	await vi.advanceTimersByTimeAsync(1100);
	runs.start(takes(1000, 'new'));
	await vi.advanceTimersByTimeAsync(1199);
	expect(seen).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	expect(seen).toEqual(['new']);
});

test('only an input that has rested is run, and the one before is told to stop', async () => {
	const { seen, runs } = recorder();
	const skipped = vi.fn(takes(10, 'skipped'));
	runs.start(skipped);
	await vi.advanceTimersByTimeAsync(199);
	let signal: AbortSignal | undefined;
	runs.start((s) => ((signal = s), takes(1000, 'old')()));
	await vi.advanceTimersByTimeAsync(300);
	expect(signal!.aborted).toBe(false);
	runs.start(takes(10, 'new'));
	expect(signal!.aborted).toBe(true);
	await vi.advanceTimersByTimeAsync(5000);
	expect(skipped).not.toHaveBeenCalled();
	expect(seen).toEqual(['new']);
});

test('a failure is reported for the newest input only, and nothing after stop', async () => {
	const { seen, runs } = recorder();
	const fails = (message: string) => () => new Promise<string>((_, reject) => setTimeout(() => reject(new Error(message)), 100));
	runs.start(fails('old'));
	await vi.advanceTimersByTimeAsync(250);
	runs.start(fails('new'));
	await vi.advanceTimersByTimeAsync(5000);
	expect(seen).toEqual(['failed: new']);
	runs.start(takes(10, 'late'));
	runs.stop();
	await vi.advanceTimersByTimeAsync(5000);
	expect(seen).toEqual(['failed: new']);
});
