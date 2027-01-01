// Runs work for the latest input only, once the input has rested.

export interface LatestHandlers<T> {
	done: (result: T) => void;
	/** Not called for work that was overtaken or stopped. */
	failed: (err: unknown) => void;
}

/**
 * `start(job)` waits `restMs`, then runs `job`. Starting again, or `stop()`,
 * drops whatever came before at once: a waiting job never runs, and the result
 * of a running one is ignored even if it arrives during the next wait. So
 * `done` is only ever called for the newest input.
 */
export function latest<T>(restMs: number, { done, failed }: LatestHandlers<T>) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current: AbortController | undefined;
	const stop = () => {
		clearTimeout(timer);
		current?.abort();
	};
	const start = (job: (signal: AbortSignal) => Promise<T>) => {
		stop();
		const mine = (current = new AbortController());
		timer = setTimeout(async () => {
			try {
				const result = await job(mine.signal);
				if (!mine.signal.aborted) done(result);
			} catch (err) {
				if (!mine.signal.aborted) failed(err);
			}
		}, restMs);
	};
	return { start, stop };
}
