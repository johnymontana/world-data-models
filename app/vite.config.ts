import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// GitHub Pages serves the app under /world-data-models; local runs use the root.
// Set BASE_PATH=/world-data-models for a Pages build.
const base = (process.env.BASE_PATH ?? '') as '' | `/${string}`;

// The engine's glue code names its .wasm with `new URL(..., import.meta.url)`,
// so the worker build emits a second 17 MB copy even though the workers are
// handed a module the page compiled and never fetch it. Drop that copy.
function dropWorkerWasm(): Plugin {
	return {
		name: 'drop-worker-wasm',
		generateBundle(_options, bundle) {
			for (const file of Object.keys(bundle)) {
				if (file.endsWith('.wasm')) delete bundle[file];
			}
		}
	};
}

export default defineConfig({
	plugins: [
		sveltekit({
			adapter: adapter({ pages: 'build', assets: 'build', strict: true }),
			paths: { base }
		})
	],
	// Store hosts are module workers: they import the engine's ES module.
	worker: { format: 'es', plugins: () => [dropWorkerWasm()] },
	// MapLibre GL JS is one 1 MB module and cannot be split; the Zarr reader's optional
	// blosc and zstd decoders are 0.6 and 0.75 MB chunks that load only if a pack uses them.
	build: { chunkSizeWarningLimit: 1100 },
	// Pre-bundling would relocate the engine's .wasm away from its glue code.
	optimizeDeps: { exclude: ['@relate/relate-wasm', '@johnymontana/spatially-relate'] },
	// Imported from the repository root: the model crates' JavaScript wrappers from ../crates; from
	// ../knowledge the shared core, which the knowledge page and the library use, and the experiments' entries.
	// The paper import worker uses the same intake as the offline host.
	server: { fs: { allow: ['../crates', '../knowledge', '../intake'] } },
	preview: { port: 4173, strictPort: true },
	test: { include: ['src/**/*.test.ts'], environment: 'node' }
});
