import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { EmissionsTable } from '../models/fair';
import { SPECIES } from './pathway';

const { emissions, select } = vi.hoisted(() => ({ emissions: vi.fn<() => Promise<EmissionsTable>>(), select: vi.fn(async () => null) }));

vi.mock('$app/paths', () => ({ asset: (path: string) => path }));
vi.mock('../models/fair', async (original) => ({ ...(await original<object>()), fairService: () => ({ emissions }) }));
vi.mock('../session', () => ({
	session: () => ({ current: { get: () => ({ path: { scenario: 'ssp245' }, status: 'running', run: null, error: null }) }, select })
}));

const { explorer } = await import('./explorer.svelte');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test('emissions that cannot be read are asked for once, and again only on a retry', async () => {
	const lab = explorer();
	// Fails before the run starts, which is when the run used to ask a second time.
	emissions.mockRejectedValue(new Error('offline'));
	lab.choose('ssp585');
	await vi.advanceTimersByTimeAsync(1000);
	expect(emissions).toHaveBeenCalledTimes(1);
	expect(lab.baseError).toBe('offline');
	expect(lab.error).toBe('offline');
	expect(select).not.toHaveBeenCalled();

	emissions.mockResolvedValue({ years: Float64Array.of(1750), series: Object.fromEntries(Object.values(SPECIES).map((name) => [name, new Float64Array(1)])) });
	lab.set(lab.pathway);
	await vi.advanceTimersByTimeAsync(1000);
	expect(emissions).toHaveBeenCalledTimes(2);
	expect(lab.baseError).toBe('');
	expect(lab.base).not.toBeNull();
	expect(select).toHaveBeenCalledOnce();
});
