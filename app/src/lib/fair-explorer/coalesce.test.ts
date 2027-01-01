import { expect, test, vi } from 'vitest';
import { Coalescer } from './coalesce';

test('one run at a time: the one under way finishes, then the newest request runs', async () => {
	vi.useFakeTimers();
	try {
		const started: number[] = [];
		const finish: (() => void)[] = [];
		const queue = new Coalescer<number>((v) => (started.push(v), new Promise((resolve) => finish.push(resolve))), 60);
		queue.request(1);
		queue.request(2);
		expect(started).toEqual([]);
		await vi.advanceTimersByTimeAsync(60);
		expect(started).toEqual([2]);
		queue.request(3);
		queue.request(4);
		await vi.advanceTimersByTimeAsync(500);
		expect(started).toEqual([2]);
		finish[0]!();
		await vi.advanceTimersByTimeAsync(0);
		expect(started).toEqual([2, 4]);
		finish[1]!();
		await vi.advanceTimersByTimeAsync(500);
		expect(started).toEqual([2, 4]);
	} finally {
		vi.useRealTimers();
	}
});
