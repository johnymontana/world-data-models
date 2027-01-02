// Spike 2. A planning estimate with 25% headroom, not a reservation.
export const STANDING_WORKER_BYTES = 256 * 1024 * 1024;

export function estimateStoreBytes(nodes: number, relationships: number): number {
	if (![nodes, relationships].every((n) => Number.isSafeInteger(n) && n >= 0))
		throw new RangeError('Store sizes must be non-negative whole numbers');
	return Math.ceil((18 * 1024 * 1024 + (nodes + relationships) * 1.2 * 1024) * 1.25);
}
