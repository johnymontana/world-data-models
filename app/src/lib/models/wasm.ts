// The WebAssembly models the app was built with. `npm run wasm` puts one
// module per model crate in ./wasm/ with an index; the globs below pick up a
// new crate without an edit here, and Vite gives each module a hashed URL.

export interface ModelModule {
	crate: string;
	/** Version from the crate's Cargo.toml. */
	version: string;
	bytes: number;
	/** SHA-256 of the module: what exactly was run, for lineage. */
	sha256: string;
	/** Absolute URL on the app's own origin, usable from a worker. */
	url: string;
}

const urls = import.meta.glob<string>('./wasm/*.wasm', { query: '?url&no-inline', import: 'default', eager: true });
const index = import.meta.glob<Omit<ModelModule, 'url'>[]>('./wasm/index.json', { import: 'default', eager: true });

/** Look up a model crate's module, for example `modelModule('wdm-fair')`. */
export function modelModule(crate: string): ModelModule {
	const entry = index['./wasm/index.json']?.find((m) => m.crate === crate);
	const url = urls[`./wasm/${crate}.wasm`];
	if (!entry || !url) throw new Error(`the ${crate} module is not in this build: run \`npm run wasm\``);
	return { ...entry, url: new URL(url, globalThis.location?.href).href };
}
