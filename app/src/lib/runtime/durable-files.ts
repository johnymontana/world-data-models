// The files of durable stores in the browser's private storage (OPFS), as the
// page sees them. The engine keeps `opfs://<name>` in the directory
// `relate/<name>` and creates that directory whenever it opens the store, so
// the page looks here first when a store must not be created, and removes the
// directory to delete one. e2e/library.mjs asserts the layout.

const ENGINE_DIRECTORY = 'relate';

/** The name the engine knows a durable store by. */
export const opfsName = (store: string) => `wdm-${store}`;

const named = (err: unknown, name: string) => err instanceof Error && err.name === name;

/** The engine's directory, or null if nothing was ever stored on this origin. */
async function engineDirectory(): Promise<FileSystemDirectoryHandle | null> {
	// Without private storage there is nothing durable.
	if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
	const root = await navigator.storage.getDirectory();
	return root.getDirectoryHandle(ENGINE_DIRECTORY).catch((err: unknown) => {
		if (named(err, 'NotFoundError')) return null;
		throw err;
	});
}

/** Whether a durable store has files. Creates none, loads no engine and needs no ownership. */
export async function durableStoreExists(store: string): Promise<boolean> {
	const directory = await engineDirectory();
	if (!directory) return false;
	return directory.getDirectoryHandle(opfsName(store)).then(
		() => true,
		(err: unknown) => {
			if (named(err, 'NotFoundError')) return false;
			throw err;
		}
	);
}

/** Remove a closed store's files. Only for the coordinator, which holds the store's name meanwhile. */
export async function removeDurableFiles(store: string): Promise<void> {
	const directory = await engineDirectory();
	if (!directory) return;
	// The handles of a worker that was stopped are released a moment later.
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await directory.removeEntry(opfsName(store), { recursive: true });
		} catch (err) {
			if (named(err, 'NotFoundError')) return;
			if (!named(err, 'NoModificationAllowedError') || attempt >= 5) throw err;
			await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
		}
	}
}
