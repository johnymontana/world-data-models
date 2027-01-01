/** Puts what an experiment shows where the browser console and the end-to-end check can read it. Call in `onMount`, and call the result when it ends. */
export function expose(name: string, parts: Record<string, () => unknown>): () => void {
	const handle = ((globalThis as { __wdm?: Record<string, unknown> }).__wdm ??= {});
	handle[name] = parts;
	return () => delete handle[name];
}
