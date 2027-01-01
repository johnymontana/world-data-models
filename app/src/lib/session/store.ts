// A value that tells its subscribers when it changes. It follows Svelte's
// store contract, so a component can read it as `$value`, and needs no
// framework otherwise.

export interface Readable<T> {
	get(): T;
	/** Calls `listener` now and on every change; returns the way to stop. */
	subscribe(listener: (value: T) => void): () => void;
}

export interface Writable<T> extends Readable<T> {
	set(value: T): void;
}

export function writable<T>(initial: T): Writable<T> {
	let value = initial;
	const listeners = new Set<(value: T) => void>();
	return {
		get: () => value,
		set(next) {
			value = next;
			for (const listener of [...listeners]) if (listeners.has(listener)) listener(next);
		},
		subscribe(listener) {
			// A wrapper, so the same function can subscribe twice.
			const own = (v: T) => listener(v);
			listeners.add(own);
			own(value);
			return () => listeners.delete(own);
		}
	};
}
