// Spike 3: a field on the globe, measured in a real browser.
//
// Builds the app, serves it with `vite preview`, drives /globe in Chromium and
// checks that the picture is the data: probe values against an independent
// decode of the Zarr files, and screenshot pixels against the colours those
// values should have, at the antimeridian, at the grid's own seam, at both
// poles and around a hole of missing cells. Then it times frames. Results are
// printed and written to docs/spikes/03-globe-field.results.json; two
// screenshots go to docs/spikes/img/.
//
//   npm run spike:globe-field                       build, then run
//   npm run spike:globe-field -- --no-build         reuse the existing build
//   npm run spike:globe-field -- --only=e,f         run only those checks
//   npm run spike:globe-field -- --frames=240       frames timed per scenario (default 120)
//   npm run spike:globe-field -- --headed           in a window: use this on a machine with a graphics card
//
// Headless Chromium has no GPU here, so WebGL runs on a software rasteriser.
// The renderer string is recorded; read the frame times as what a CPU can do,
// not as what a graphics card will.
//
// Playwright and Chromium are expected to be installed globally; they are not
// dependencies of the app.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gunzipSync, gzipSync } from 'node:zlib';

const { chromium } = createRequire(import.meta.url)('playwright');

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = join(appDir, '..', 'docs', 'spikes');
const resultsFile = join(docsDir, '03-globe-field.results.json');
const imageDir = join(docsDir, 'img');
const base = process.env.BASE_PATH ?? '';
const port = Number(process.env.PORT ?? 4173);
const origin = `http://localhost:${port}`;
const url = `${origin}${base}/globe`;

const VIEWPORT = { width: 1280, height: 800 };
const FRAMES = Number(process.argv.find((a) => a.startsWith('--frames='))?.slice(9) ?? 120);
/** Largest difference, per colour channel out of 255, between a pixel and the colour its value should have. */
const COLOUR_TOLERANCE = 6;
/** Warming used for the picture checks: large enough that the ramp is well exercised. */
const CHECK_DELTA = 4;

const results = { when: new Date().toISOString(), environment: {}, checks: [], data: {}, timings: {}, frames: {}, sizes: {}, limits: {}, notes: [] };
const round = (n, digits = 1) => Number(n.toFixed(digits));

/** `--only=d,e` runs just those checks, for working on one of them. */
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');

async function check(id, description, fn) {
	if (only && !only.includes(id)) return;
	const entry = { id, description, pass: false, detail: '' };
	results.checks.push(entry);
	try {
		entry.detail = (await fn()) ?? '';
		entry.pass = true;
	} catch (err) {
		entry.detail = err instanceof Error ? err.message : String(err);
	}
	console.log(`${entry.pass ? 'PASS' : 'FAIL'}  ${id}  ${description}${entry.detail ? `\n      ${entry.detail}` : ''}`);
}

function expect(condition, message) {
	if (!condition) throw new Error(message);
}

// ---- the pack, decoded here without the app's reader ------------------------

/** Read the built pack straight from disk: gunzip each chunk and lay it into the array, per the Zarr v3 metadata. */
function readPackFromDisk() {
	const pack = join(appDir, 'build', 'packs', 'patterns');
	const manifest = JSON.parse(readFileSync(join(pack, 'manifest.json'), 'utf8'));
	const entry = manifest.arrays[0];
	for (const file of manifest.files) {
		const bytes = readFileSync(join(pack, file.file));
		expect(createHash('sha256').update(bytes).digest('hex') === file.sha256, `${file.file}: checksum differs from the manifest`);
	}
	const readArray = (name, Type) => {
		const meta = JSON.parse(readFileSync(join(pack, entry.store, name, 'zarr.json'), 'utf8'));
		const codecs = meta.codecs.map((c) => c.name).join('+');
		expect(codecs === 'bytes+gzip' && meta.codecs[0].configuration.endian === 'little', `${name}: unexpected codecs ${codecs}`);
		const shape = meta.shape;
		const chunk = meta.chunk_grid.configuration.chunk_shape;
		const rows = shape.length === 2 ? shape[0] : 1;
		const cols = shape.at(-1);
		const chunkRows = shape.length === 2 ? chunk[0] : 1;
		const chunkCols = chunk.at(-1);
		const out = new Type(rows * cols);
		for (let cj = 0; cj * chunkRows < rows; cj += 1) {
			for (let ci = 0; ci * chunkCols < cols; ci += 1) {
				const key = shape.length === 2 ? ['c', cj, ci] : ['c', ci];
				const raw = gunzipSync(readFileSync(join(pack, entry.store, name, ...key.map(String))));
				const values = new Type(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
				for (let r = 0; r < chunkRows && cj * chunkRows + r < rows; r += 1) {
					for (let c = 0; c < chunkCols && ci * chunkCols + c < cols; c += 1) {
						out[(cj * chunkRows + r) * cols + ci * chunkCols + c] = values[r * chunkCols + c];
					}
				}
			}
		}
		return { data: out, shape, chunk };
	};
	const field = readArray(entry.array, Float32Array);
	return { manifest, entry, data: field.data, nlat: field.shape[0], nlon: field.shape[1], chunk: field.chunk, lat: readArray('lat', Float64Array).data, lon: readArray('lon', Float64Array).data };
}

// ---- page helpers ----------------------------------------------------------

async function open(context, search = '') {
	const page = await context.newPage();
	const network = { external: [], responses: [] };
	page.on('pageerror', (err) => results.notes.push(`page error: ${err.message}`));
	page.on('request', (request) => {
		if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(origin)) network.external.push(request.url());
	});
	// Body bytes as they crossed the wire. Requests made by the map's worker are reported here too.
	page.on('requestfinished', async (request) => {
		const sizes = await request.sizes().catch(() => null);
		if (sizes) network.responses.push({ url: request.url(), bytes: sizes.responseBodySize });
	});
	await page.goto(url + search);
	await page.getByTestId('globe-status').filter({ hasText: 'Field ready.' }).waitFor({ timeout: 60_000 });
	return { page, network };
}

/** Run a function in the page with the globe handle. Arguments and results must be JSON. */
const globe = (page, fn, arg) => page.evaluate(`(${fn})(globalThis.__wdm.globe, ${JSON.stringify(arg ?? null)})`);

/** Move the camera and wait for the frame. */
const lookAt = (page, center, zoom) =>
	globe(
		page,
		async (g, view) => {
			g.map.jumpTo(view);
			// Ask for a frame even if the camera did not move, so that `idle` is sure to follow.
			g.map.triggerRepaint();
			await new Promise((resolve) => g.map.once('idle', resolve));
		},
		{ center, zoom }
	);

/** Hide what would cover field pixels (panel, map controls, basemap vectors), so every globe pixel is the field or a gap. */
async function bareGlobe(page) {
	await page.addStyleTag({ content: '.panel, .maplibregl-control-container { display: none !important; }' });
	await globe(page, (g) => {
		for (const layer of ['land', 'coastline']) g.map.setLayoutProperty(layer, 'visibility', 'none');
	});
}

/** Colours of screenshot pixels: the PNG is decoded by the page, which already has a decoder. */
async function screenshotPixels(page, points) {
	const png = await page.screenshot();
	return page.evaluate(
		async ({ b64, points }) => {
			const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
			const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
			context.drawImage(bitmap, 0, 0);
			const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
			return { width: bitmap.width, height: bitmap.height, colours: points.map(([x, y]) => Array.from(data.subarray(4 * (y * bitmap.width + x), 4 * (y * bitmap.width + x) + 3))) };
		},
		{ b64: png.toString('base64'), points }
	);
}

/**
 * For device pixels of a screenshot: where each lands on the globe and what the CPU says the field is there.
 * `points` are given, or a regular lattice is used; `along` adds pixels around a list of [lon, lat] landmarks.
 */
const describePixels = (page, request) =>
	globe(
		page,
		(g, { stride, along, reach }) => {
			const dpr = devicePixelRatio;
			const rect = g.map.getContainer().getBoundingClientRect();
			const width = Math.round(innerWidth * dpr);
			const height = Math.round(innerHeight * dpr);
			const toMap = (x, y) => [(x + 0.5) / dpr - rect.left, (y + 0.5) / dpr - rect.top];
			const onGlobe = (x, y) => {
				const point = toMap(x, y);
				if (point[0] < 0 || point[1] < 0 || point[0] >= rect.width || point[1] >= rect.height) return null;
				const lngLat = g.map.unproject(point);
				const back = g.map.project(lngLat);
				return Math.hypot(back.x - point[0], back.y - point[1]) < 0.25 ? lngLat : null;
			};
			const pixels = [];
			const seen = new Set();
			const add = (x, y) => {
				if (x < 0 || y < 0 || x >= width || y >= height || seen.has(y * width + x)) return;
				seen.add(y * width + x);
				const lngLat = onGlobe(x, y);
				if (!lngLat) return;
				// Stay off the limb, where a pixel is partly sky.
				if (![-3, 3].every((d) => onGlobe(x + d, y) && onGlobe(x, y + d))) return;
				const here = g.probe(lngLat.lng, lngLat.lat);
				// A pixel that straddles two cells has no single right colour in the raw-cell rendering.
				const straddles = [-1, 1].some((d) => {
					const a = onGlobe(x + d * 0.75, y);
					const b = onGlobe(x, y + d * 0.75);
					const pa = a && g.probe(a.lng, a.lat);
					const pb = b && g.probe(b.lng, b.lat);
					return !pa || !pb || pa.i !== here.i || pa.j !== here.j || pb.i !== here.i || pb.j !== here.j;
				});
				// Nor, in either rendering, does a pixel on the rim of a hole.
				const rim = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => {
					const near = onGlobe(x + dx, y + dy);
					return !near || Number.isNaN(g.probe(near.lng, near.lat).pattern) !== Number.isNaN(here.pattern);
				}));
				pixels.push({ x, y, lon: lngLat.lng, lat: lngLat.lat, i: here.i, j: here.j, pattern: here.pattern, interpolated: here.interpolated, straddles, rim });
			};
			if (stride) {
				for (let y = Math.floor(stride / 2); y < height; y += stride) for (let x = Math.floor(stride / 2); x < width; x += stride) add(x, y);
			}
			let landmarksOnScreen = 0;
			for (const [lon, lat] of along ?? []) {
				const p = g.map.project([lon, lat]);
				// A landmark on the far side projects onto the disc too; keep the ones that are really there.
				if (g.map.unproject(p).distanceTo({ lng: lon, lat }) > 1000) continue;
				landmarksOnScreen += 1;
				const x = Math.floor((p.x + rect.left) * dpr);
				const y = Math.floor((p.y + rect.top) * dpr);
				for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) add(x + dx, y + dy);
			}
			return { pixels, landmarksOnScreen };
		},
		request
	);

const hexRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** The ramp's colour for a value: written here independently of the app's ramp code. */
function expectedColour(ramp, value) {
	const t = Math.min(Math.max((value - ramp.domain[0]) / (ramp.domain[1] - ramp.domain[0]), 0), 1) * (ramp.stops.length - 1);
	const lower = Math.min(Math.floor(t), ramp.stops.length - 2);
	const a = hexRgb(ramp.stops[lower]);
	const b = hexRgb(ramp.stops[lower + 1]);
	return a.map((channel, k) => channel + (b[k] - channel) * (t - lower));
}

const colourDistance = (a, b) => Math.max(...a.map((channel, k) => Math.abs(channel - b[k])));

/**
 * Compare a view's pixels with the colours their values should have.
 * Missing cells must show the background; everything else must match the ramp.
 */
async function verifyView(page, { name, center, zoom, rawCells, stride = 11, along, reach = 4, minLandmarks = 0, delta = CHECK_DELTA, settleMs = 0, report = false }) {
	await globe(page, (g, raw) => g.setRawCells(raw), rawCells);
	await lookAt(page, center, zoom);
	// A layer that loads data as the camera moves needs a moment more than the map does.
	if (settleMs) await page.waitForTimeout(settleMs);
	const { ramp, colours } = await globe(page, (g) => ({ ramp: g.ramp, colours: g.colours }));
	const { pixels, landmarksOnScreen } = await describePixels(page, { stride, along, reach });
	const shot = await screenshotPixels(page, pixels.map((p) => [p.x, p.y]));
	const background = hexRgb(colours.ocean);
	let compared = 0;
	let gaps = 0;
	let worst = { distance: 0 };
	const wrong = [];
	pixels.forEach((pixel, k) => {
		if (pixel.rim || (rawCells && pixel.straddles)) return;
		const value = rawCells ? pixel.pattern : pixel.interpolated;
		const seen = shot.colours[k];
		compared += 1;
		const missing = value === null || Number.isNaN(value);
		if (missing) gaps += 1;
		const distance = colourDistance(seen, missing ? background : expectedColour(ramp, delta * value));
		if (distance > worst.distance) worst = { distance: round(distance), lon: round(pixel.lon, 3), lat: round(pixel.lat, 3), seen };
		if (distance > COLOUR_TOLERANCE) wrong.push({ x: pixel.x, y: pixel.y, lon: round(pixel.lon, 3), lat: round(pixel.lat, 3), value, seen });
	});
	const summary = { name, rawCells, pixelsCompared: compared, gapPixels: gaps, landmarksOnScreen, worstChannelDifference: worst.distance, wrong: wrong.length };
	// `report` records what was found without judging it: used for the route that was not chosen.
	if (report) return { ...summary, worst };
	results.data.views = [...(results.data.views ?? []), summary];
	expect(compared > 200, `${name}: only ${compared} pixels to compare`);
	expect(landmarksOnScreen >= minLandmarks, `${name}: ${landmarksOnScreen} landmarks on screen, expected at least ${minLandmarks}`);
	expect(wrong.length === 0, `${name}: ${wrong.length} of ${compared} pixels are off by more than ${COLOUR_TOLERANCE}/255; worst ${JSON.stringify(worst)}; first ${JSON.stringify(wrong.slice(0, process.env.DEBUG_PIXELS ? 60 : 3))}`);
	return summary;
}

const describe = (s) => `${s.name}${s.rawCells ? ' (raw cells)' : ''}: ${s.pixelsCompared} px, worst ${s.worstChannelDifference}/255`;

// ---- frame timing ----------------------------------------------------------

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
function stats(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return { n: sorted.length, p50: round(percentile(sorted, 0.5), 2), p95: round(percentile(sorted, 0.95), 2), max: round(sorted.at(-1), 2), mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length, 2) };
}

/**
 * Time one scenario three ways.
 * `raf`: intervals between animation frames while the page changes something every frame. It cannot go below the
 *   browser's frame interval, and with a software rasteriser it can run ahead of the pixels, so it is the weakest.
 * `script`: change something and have the map issue its draw calls now: the main-thread cost of a frame, which
 *   does not depend on the graphics hardware.
 * `draw`: the same, then wait for the pixels: the whole cost of a frame on this rasteriser.
 */
async function timeFrames(page, scenario) {
	const raw = await globe(
		page,
		async (g, { scenario, frames }) => {
			const map = g.map;
			const gl = map.getCanvas().getContext('webgl2');
			const start = map.getCenter();
			const fields = scenario.upload ? [g.field.data, g.field.data.map((v) => v * 0.999)] : null;
			const uploadMs = [];
			const step = async (i) => {
				if (scenario.delta) await g.setDelta(5 * (1 - Math.abs(((i / frames) * 4) % 2 - 1)));
				if (scenario.rotate) map.jumpTo({ center: [start.lng + i * 1.5, start.lat] });
				if (scenario.upload) g.layer.setData(fields[i % 2]);
				if (!scenario.delta && !scenario.rotate && !scenario.upload) map.triggerRepaint();
			};
			const raf = [];
			await new Promise((resolve) => {
				let i = 0;
				let last;
				const tick = (now) => {
					// The first few frames compile shaders and warm caches.
					if (last !== undefined && i > 10) raf.push(now - last);
					last = now;
					if (i >= frames + 10) return resolve();
					void step(i);
					i += 1;
					requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			});
			const script = [];
			const draw = [];
			const pixel = new Uint8Array(4);
			for (let i = 0; i < frames; i += 1) {
				await step(i);
				const t0 = performance.now();
				map.redraw();
				script.push(performance.now() - t0);
				// Reading a pixel back waits for the rasteriser to finish the frame.
				gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
				draw.push(performance.now() - t0);
				if (scenario.upload) uploadMs.push(g.layer.lastUploadMs);
			}
			map.jumpTo({ center: start });
			return { raf, script, draw, uploadMs };
		},
		{ scenario, frames: FRAMES }
	);
	return { raf: stats(raw.raf), script: stats(raw.script), draw: stats(raw.draw), ...(raw.uploadMs.length ? { uploadCall: stats(raw.uploadMs) } : {}) };
}

/** What this WebGL2 implementation offers, and what bigger uploads cost, measured in a context of its own. */
const probeLimits = (page) =>
	page.evaluate(async () => {
		const gl = document.createElement('canvas').getContext('webgl2');
		const info = gl.getExtension('WEBGL_debug_renderer_info');
		const pixel = new Uint8Array(4);
		const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
		const timed = (fn) => {
			const t0 = performance.now();
			fn();
			gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
			return performance.now() - t0;
		};
		const upload2d = (width, height) => {
			const data = new Float32Array(width * height);
			gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
			gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, width, height);
			return median(Array.from({ length: 15 }, () => timed(() => gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.FLOAT, data))));
		};
		const uploadArray = (width, height, layers) => {
			const data = new Float32Array(width * height * layers);
			gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
			gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R32F, width, height, layers);
			const ms = median(Array.from({ length: 7 }, () => timed(() => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, width, height, layers, gl.RED, gl.FLOAT, data))));
			return gl.getError() === gl.NO_ERROR ? ms : null;
		};
		const adapter = 'gpu' in navigator ? await navigator.gpu.requestAdapter().catch(() => null) : null;
		return {
			renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
			vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
			version: gl.getParameter(gl.VERSION),
			maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
			max3dTextureSize: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE),
			maxArrayTextureLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
			maxTextureImageUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
			floatTextureLinearFiltering: gl.getExtension('OES_texture_float_linear') !== null,
			floatRenderTargets: gl.getExtension('EXT_color_buffer_float') !== null,
			webgpu: { api: 'gpu' in navigator, adapter: adapter !== null },
			uploadMs: {
				'288x180 r32f (this pack, 0.2 MB)': upload2d(288, 180),
				'1440x721 r32f (0.25 degree, 4.2 MB)': upload2d(1440, 721),
				'288x180x12 r32f array (12 months, 2.5 MB)': uploadArray(288, 180, 12),
				'1440x721x12 r32f array (0.25 degree, 12 months, 50 MB)': uploadArray(1440, 721, 12)
			}
		};
	});

// ---- server and sizes ------------------------------------------------------

async function serve() {
	const child = spawn(process.execPath, [join(appDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(port), '--strictPort'], {
		cwd: appDir,
		env: process.env,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let output = '';
	child.stdout.on('data', (chunk) => (output += chunk));
	child.stderr.on('data', (chunk) => (output += chunk));
	for (let i = 0; i < 100; i += 1) {
		if (child.exitCode !== null) throw new Error(`vite preview exited:\n${output}`);
		if (await fetch(url).then((r) => r.ok, () => false)) return child;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	child.kill();
	throw new Error(`vite preview did not answer at ${url}:\n${output}`);
}

/** Group what one page load fetched, by what it is. */
function transferSummary(network) {
	const group = (test) => {
		const hits = network.responses.filter((r) => test(new URL(r.url).pathname));
		return { requests: hits.length, bytes: hits.reduce((n, r) => n + r.bytes, 0) };
	};
	return {
		pack: group((path) => path.includes('/packs/patterns/')),
		basemap: group((path) => path.includes('/basemap/')),
		// The map's worker script is fetched in a way that hides its size; see `mapWorker` for it.
		scriptsAndStyles: group((path) => /\.(js|css)$/.test(path)),
		total: group(() => true)
	};
}

/** Raw and gzip size of the build's files whose names match. */
function builtFiles(pattern) {
	const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
	const files = walk(join(appDir, 'build')).filter((f) => pattern.test(f));
	return { files: files.length, bytes: files.reduce((n, f) => n + statSync(f).size, 0), gzipBytes: files.reduce((n, f) => n + gzipSync(readFileSync(f), { level: 9 }).length, 0) };
}

function packOnDisk() {
	const pack = join(appDir, 'build', 'packs', 'patterns');
	const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
	const files = walk(pack);
	return {
		files: files.length,
		bytes: files.reduce((n, f) => n + statSync(f).size, 0),
		// Chunks are already gzip inside; this is what a host's own compression would still save.
		gzipBytes: files.reduce((n, f) => n + gzipSync(readFileSync(f), { level: 9 }).length, 0),
		brotliBytes: files.reduce((n, f) => n + brotliCompressSync(readFileSync(f)).length, 0)
	};
}

// ---- the run ---------------------------------------------------------------

if (!process.argv.includes('--no-build')) {
	const build = spawnSync('npm', ['run', 'build'], { cwd: appDir, env: process.env, stdio: 'inherit' });
	if (build.status !== 0) process.exit(build.status ?? 1);
}

const server = await serve();
// `--headed` opens a window, which on a machine with a graphics card puts WebGL on it.
const headed = process.argv.includes('--headed');
const browser = await chromium.launch({ headless: !headed });
const version = (name) => JSON.parse(readFileSync(join(appDir, 'node_modules', ...name.split('/'), 'package.json'), 'utf8')).version;
results.environment = {
	chromium: browser.version(),
	headless: !headed,
	node: process.version,
	cpus: cpus().length,
	cpu: cpus()[0]?.model,
	platform: `${process.platform} ${process.arch}`,
	base: base || '/',
	viewport: VIEWPORT,
	'maplibre-gl': version('maplibre-gl'),
	zarrita: version('zarrita'),
	'@carbonplan/zarr-layer': version('@carbonplan/zarr-layer')
};

try {
	const disk = readPackFromDisk();
	const grid = { nlon: disk.nlon, nlat: disk.nlat, lon0: disk.lon[0], dlon: disk.lon[1] - disk.lon[0], lat0: disk.lat[0], dlat: disk.lat[1] - disk.lat[0] };
	results.data.pack = { name: disk.manifest.name, synthetic: disk.manifest.synthetic, licence: disk.manifest.licence, grid, chunks: disk.chunk, statistics: disk.entry.statistics };

	// One context at one device pixel per CSS pixel for timing, one at two for the pictures.
	const timing = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
	const retina = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });

	// A context of its own for the first load, so nothing is served from the browser's cache.
	const first = await open(await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 }));
	const page = first.page;

	// (a) first frame, from this origin only
	await check('a', 'the field is read from the Zarr pack and drawn on the globe, with every request going to the app\'s own origin', async () => {
		results.limits = await probeLimits(page);
		results.environment.renderer = results.limits.renderer;
		const state = await globe(page, (g) => ({ implementation: g.implementation, timings: g.timings, uploads: g.layer.uploads, bytesRead: g.field.bytesRead, filesRead: g.field.filesRead, projection: g.map.getProjection()?.type }));
		// A second load, so the first-frame time is not just the first one's luck.
		const second = await open(timing);
		const again = await globe(second.page, (g) => g.timings);
		await second.page.close();
		results.timings = {
			navigationToFirstFieldFrameMs: [round(state.timings.firstFieldFrameMs), round(again.firstFieldFrameMs)],
			packFetchVerifyDecodeMs: [round(state.timings.packMs), round(again.packMs)]
		};
		results.sizes.transfer = transferSummary(first.network);
		results.sizes.packOnDisk = packOnDisk();
		results.sizes.mapWorker = builtFiles(/maplibre-gl-worker.*\.mjs$/);
		results.sizes.basemapOnDisk = builtFiles(/\/basemap\/.*\.geojson$/);
		results.sizes.texture = { width: grid.nlon, height: grid.nlat, format: 'R32F', bytes: grid.nlon * grid.nlat * 4 };
		expect(first.network.external.length === 0, `requests left the origin: ${first.network.external.slice(0, 3)}`);
		expect(state.implementation === 'custom-layer' && state.uploads === 1 && state.projection === 'globe', JSON.stringify(state));
		// The page reads the three arrays and has no use for the group's own metadata file.
		const needed = disk.manifest.files.filter((f) => f.file !== `${disk.entry.store}/zarr.json`).reduce((n, f) => n + f.bytes, 0);
		expect(state.bytesRead === needed, `the page verified ${state.bytesRead} bytes, the arrays' files are ${needed}`);
		return `first field frame ${results.timings.navigationToFirstFieldFrameMs.join(' and ')} ms after navigation; pack ${results.sizes.transfer.pack.bytes} bytes in ${results.sizes.transfer.pack.requests} requests; renderer ${results.limits.renderer}`;
	});

	// (b) the probe returns the Zarr's own numbers
	await check('b', 'probe values equal the values in the Zarr files, decoded independently, at known cells including the seam and the poles', async () => {
		const cells = [
			[0, 0], [0, grid.nlon - 1], [grid.nlat - 1, 0], [grid.nlat - 1, grid.nlon - 1], // corners: both poles, both sides of the grid's seam
			[18, 144], [18, 143], // either side of the antimeridian, where the field has its minimum
			[167, 39], [145, 260], [90, 168], [113, 8], [59, 120], [45, 89], [89, 143], [90, 144] // the maximum, the chunk corners and a few others
		];
		const points = cells.flatMap(([j, i]) => {
			const lon = grid.lon0 + i * grid.dlon;
			const lat = grid.lat0 + j * grid.dlat;
			// The centre, and points just inside two opposite corners of the cell, in both longitude conventions.
			return [[lon, lat], [lon - 0.49 * grid.dlon, lat - 0.49 * grid.dlat], [lon + 0.49 * grid.dlon - 360, lat + 0.49 * grid.dlat]].map(([x, y]) => ({ j, i, lon: x, lat: y }));
		});
		// Beyond the last rows' centres: the caps up to the poles themselves.
		points.push({ j: 0, i: 100, lon: grid.lon0 + 100 * grid.dlon, lat: -90 }, { j: grid.nlat - 1, i: 200, lon: grid.lon0 + 200 * grid.dlon, lat: 90 });
		const seen = await globe(page, (g, pts) => pts.map((p) => g.probe(p.lon, p.lat)), points);
		const wrong = points.filter((p, k) => seen[k].i !== p.i || seen[k].j !== p.j || seen[k].pattern !== disk.data[p.j * grid.nlon + p.i]);
		expect(wrong.length === 0, `${wrong.length} of ${points.length} probes differ, first ${JSON.stringify(wrong[0])}`);
		// Every cell, not just the chosen ones.
		const all = await globe(page, (g) => Array.from(g.field.data));
		const differing = all.reduce((n, value, k) => n + (value === disk.data[k] ? 0 : 1), 0);
		expect(all.length === disk.data.length && differing === 0, `${differing} of ${all.length} cells differ from the files`);
		// The area-weighted mean is 1 by construction: a check on orientation as much as on values.
		let sum = 0;
		let weight = 0;
		for (let j = 0; j < grid.nlat; j += 1) {
			const lat = grid.lat0 + j * grid.dlat;
			const w = Math.sin(((lat + grid.dlat / 2) * Math.PI) / 180) - Math.sin(((lat - grid.dlat / 2) * Math.PI) / 180);
			for (let i = 0; i < grid.nlon; i += 1) sum += w * disk.data[j * grid.nlon + i];
			weight += w * grid.nlon;
		}
		expect(Math.abs(sum / weight - 1) < 1e-5, `area-weighted mean is ${sum / weight}`);
		return `${points.length} probes and all ${all.length} cells equal the files exactly; area-weighted mean ${(sum / weight).toFixed(6)}`;
	});

	// (c) the probe in the UI
	await check('c', 'hovering the globe shows the cell value and the scaled value for the point under the pointer', async () => {
		await globe(page, (g) => g.setDelta(2));
		const box = await page.locator('.map').boundingBox();
		const at = { x: Math.round(box.width * 0.7), y: Math.round(box.height * 0.45) };
		await page.mouse.move(box.x + at.x, box.y + at.y);
		await page.getByTestId('probe-pattern').waitFor();
		const expected = await globe(page, (g, p) => { const ll = g.map.unproject([p.x, p.y]); return g.probe(ll.lng, ll.lat); }, at);
		const number = async (id) => Number((await page.getByTestId(id).textContent()).replace('−', '-').match(/[-+]?[\d.]+/)[0]);
		const shown = { pattern: await number('probe-pattern'), drawn: await number('probe-drawn'), scaled: await number('probe-scaled') };
		expect(Math.abs(shown.pattern - disk.data[expected.j * grid.nlon + expected.i]) < 5e-5, `stored value shown ${shown.pattern}, file has ${disk.data[expected.j * grid.nlon + expected.i]}`);
		expect(Math.abs(shown.drawn - expected.interpolated) < 5e-4 && Math.abs(shown.scaled - 2 * expected.interpolated) < 5e-3, JSON.stringify({ shown, expected }));
		await page.mouse.move(box.x + box.width - 5, box.y + 5);
		await page.getByTestId('probe').filter({ hasText: 'Move over the globe' }).waitFor();
		return `at ${expected.lat.toFixed(2)}, ${expected.lon.toFixed(2)}: cell ${shown.pattern}, drawn ${shown.drawn}, at 2 °C ${shown.scaled} °C; off the globe the readout clears`;
	});

	// Pictures are checked at two device pixels per CSS pixel, with nothing drawn over the field.
	const shots = (await open(retina)).page;
	await globe(shots, (g, delta) => g.setDelta(delta), 3);
	mkdirSync(imageDir, { recursive: true });

	await check('g', 'two screenshots at device scale factor 2 are saved', async () => {
		await lookAt(shots, [15, 30], 2.1);
		await shots.screenshot({ path: join(imageDir, '03-globe-field.png') });
		// The antimeridian and the South Pole as raw cells, with a value pinned on the far side of the seam.
		await globe(shots, (g) => g.setRawCells(true));
		await lookAt(shots, [180, -62], 3.2);
		const box = await shots.locator('.map').boundingBox();
		const point = await globe(shots, (g) => { const p = g.map.project([-178.5, -71.5]); return { x: p.x, y: p.y }; });
		await shots.mouse.click(box.x + point.x, box.y + point.y);
		await shots.getByTestId('probe').filter({ hasText: 'pinned' }).waitFor();
		await shots.screenshot({ path: join(imageDir, '03-globe-field-antimeridian-cells.png') });
		await globe(shots, (g) => g.setRawCells(false));
		const sizes = ['03-globe-field.png', '03-globe-field-antimeridian-cells.png'].map((f) => `${f} ${statSync(join(imageDir, f)).size} bytes`);
		return sizes.join(', ');
	});

	await bareGlobe(shots);
	await globe(shots, (g, delta) => g.setDelta(delta), CHECK_DELTA);
	const meridian = (lon) => Array.from({ length: 341 }, (_, k) => [lon, -85 + k * 0.5]);

	// (d) the picture is the data, everywhere
	await check('d', 'screenshot pixels have the colours their values should have, in both renderings', async () => {
		const views = [];
		for (const rawCells of [false, true]) {
			views.push(await verifyView(shots, { name: 'Africa and Europe', center: [15, 30], zoom: 2.1, rawCells }));
			views.push(await verifyView(shots, { name: 'Pacific', center: [-150, -10], zoom: 2.1, rawCells }));
		}
		return views.map(describe).join('; ');
	});

	// (e) antimeridian and the grid's own seam
	await check('e', 'no gap and no doubled column at ±180° (the mesh seam) or at 0° (where the 0–360° grid wraps): pixels either side are the field', async () => {
		const views = [];
		for (const rawCells of [false, true]) {
			views.push(await verifyView(shots, { name: 'antimeridian', center: [180, 0], zoom: 2.4, rawCells, along: meridian(180), minLandmarks: 200 }));
			views.push(await verifyView(shots, { name: 'antimeridian, close', center: [180, -71.5], zoom: 5.5, rawCells, along: meridian(180), reach: 8, minLandmarks: 20 }));
			views.push(await verifyView(shots, { name: 'Greenwich', center: [0, 10], zoom: 2.4, rawCells, along: meridian(0), minLandmarks: 200 }));
			views.push(await verifyView(shots, { name: 'Greenwich, close', center: [0, 51.5], zoom: 5.5, rawCells, along: meridian(0), reach: 8, minLandmarks: 20 }));
		}
		expect(views.every((v) => v.gapPixels === 0), 'background shows through at a seam');
		return views.map(describe).join('; ');
	});

	// (f) poles
	await check('f', 'both poles are filled: pixels at and around each pole are the field', async () => {
		const views = [];
		for (const rawCells of [false, true]) {
			for (const [name, lat] of [['North Pole', 90], ['South Pole', -90]]) {
				const ring = [[0, lat], ...Array.from({ length: 72 }, (_, k) => [k * 5, lat - Math.sign(lat) * 0.3]), ...Array.from({ length: 72 }, (_, k) => [k * 5, lat - Math.sign(lat) * 1.2])];
				views.push(await verifyView(shots, { name, center: [30, Math.sign(lat) * 80], zoom: 3.6, rawCells, along: ring, reach: 3, minLandmarks: 145 }));
			}
		}
		expect(views.every((v) => v.gapPixels === 0), 'background shows through at a pole');
		return views.map(describe).join('; ');
	});

	// (h) missing values
	await check('h', 'missing cells are not drawn and do not bleed: a hole shows the background, and its rim keeps the colours of the valid cells', async () => {
		// Knock out a block of cells that crosses the grid's seam, and one lone cell.
		const hole = { rows: [100, 112], columns: [-6, 9], lone: [120, 20] };
		await globe(shots, (g, h) => {
			const { nlon } = g.field.grid;
			const data = g.field.data.slice();
			for (let j = h.rows[0]; j <= h.rows[1]; j += 1) for (let i = h.columns[0]; i <= h.columns[1]; i += 1) data[j * nlon + ((i + nlon) % nlon)] = NaN;
			data[h.lone[0] * nlon + h.lone[1]] = NaN;
			// The probe reads the same array the layer draws.
			g.field.data.set(data);
			g.layer.setData(g.field.data);
		}, hole);
		const views = [];
		for (const rawCells of [false, true]) views.push(await verifyView(shots, { name: 'hole across the seam', center: [3, 20], zoom: 4.6, rawCells, stride: 5 }));
		expect(views.every((v) => v.gapPixels > 2000), `expected the hole to cover thousands of pixels: ${views.map((v) => v.gapPixels)}`);
		await globe(shots, (g, values) => { g.field.data.set(values); g.layer.setData(g.field.data); }, Array.from(disk.data));
		return views.map((v) => `${describe(v)}, ${v.gapPixels} gap px`).join('; ');
	});

	// (i) frames
	await check('i', 'frame times are recorded while animating the warming, rotating the globe and re-uploading the texture', async () => {
		await globe(page, (g) => { g.map.jumpTo({ center: [10, 25], zoom: 2 }); return g.setRawCells(false); });
		const scenarios = {
			'idle repaint (nothing changes)': {},
			'animate warming, still camera (uniform only)': { delta: true },
			'rotate globe, warming fixed': { rotate: true },
			'rotate globe and animate warming': { delta: true, rotate: true },
			're-upload the field texture every frame, still camera': { upload: true }
		};
		for (const [name, scenario] of Object.entries(scenarios)) results.frames[`custom layer, 1x: ${name}`] = await timeFrames(page, scenario);
		await globe(page, (g) => g.setRawCells(true));
		results.frames['custom layer, 1x: animate warming, raw cells'] = await timeFrames(page, { delta: true });
		await globe(page, (g) => g.setRawCells(false));
		// The basemap alone, to see what the field layer adds.
		await globe(page, (g) => g.map.setLayoutProperty('field', 'visibility', 'none'));
		results.frames['basemap only, 1x: idle repaint (nothing changes)'] = await timeFrames(page, {});
		results.frames['basemap only, 1x: rotate globe'] = await timeFrames(page, { rotate: true });
		await globe(page, (g) => g.map.setLayoutProperty('field', 'visibility', 'visible'));

		// Four times the pixels.
		const dense = (await open(retina)).page;
		results.frames['custom layer, 2x: animate warming, still camera (uniform only)'] = await timeFrames(dense, { delta: true });
		results.frames['custom layer, 2x: rotate globe and animate warming'] = await timeFrames(dense, { delta: true, rotate: true });
		await dense.close();

		const animate = results.frames['custom layer, 1x: animate warming, still camera (uniform only)'];
		const upload = results.frames['custom layer, 1x: re-upload the field texture every frame, still camera'];
		expect(animate.raf.n === FRAMES && upload.uploadCall.n === FRAMES, 'missing frames');
		return `software-rendered. Animate warming: script p50 ${animate.script.p50} ms, draw p50 ${animate.draw.p50} ms, p95 ${animate.draw.p95} ms; frame interval p50 ${animate.raf.p50} ms. Re-upload every frame: draw p50 ${upload.draw.p50} ms, of which the upload call ${upload.uploadCall.p50} ms`;
	});

	// (j) the other route
	await check('j', '@carbonplan/zarr-layer draws the same pack on the same globe with a custom uniform, and is timed', async () => {
		const other = await open(await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 }), '?impl=zarr-layer');
		const state = await globe(other.page, (g) => ({ implementation: g.implementation, timings: g.timings }));
		expect(state.implementation === 'zarr-layer', JSON.stringify(state));
		results.timings.zarrLayerNavigationToFirstFieldFrameMs = round(state.timings.firstFieldFrameMs);
		results.sizes.zarrLayerTransfer = transferSummary(other.network);
		await globe(other.page, (g) => g.map.jumpTo({ center: [10, 25], zoom: 2 }));
		results.frames['zarr-layer, 1x: animate warming, still camera (uniform only)'] = await timeFrames(other.page, { delta: true });
		results.frames['zarr-layer, 1x: rotate globe and animate warming'] = await timeFrames(other.page, { delta: true, rotate: true });
		const frames = results.frames['zarr-layer, 1x: animate warming, still camera (uniform only)'];
		await other.page.close();

		// Its picture against the same numbers. It draws cells unfiltered, so the raw-cell expectation applies.
		const picture = (await open(retina, '?impl=zarr-layer')).page;
		await bareGlobe(picture);
		await globe(picture, (g, delta) => g.setDelta(delta), CHECK_DELTA);
		const views = [];
		for (const view of [
			{ name: 'Africa and Europe', center: [15, 30], zoom: 2.1 },
			{ name: 'antimeridian', center: [180, 0], zoom: 2.4, along: meridian(180) },
			{ name: 'antimeridian, close', center: [180, -71.5], zoom: 5.5, along: meridian(180), reach: 8 },
			{ name: 'Greenwich, close', center: [0, 51.5], zoom: 5.5, along: meridian(0), reach: 8 },
			{ name: 'North Pole', center: [30, 80], zoom: 3.6 },
			{ name: 'South Pole', center: [30, -80], zoom: 3.6 }
		]) {
			views.push(await verifyView(picture, { ...view, rawCells: true, settleMs: 1500, report: true }));
		}
		results.data.zarrLayerViews = views;
		await picture.close();
		const picturesOk = views.filter((v) => v.wrong === 0).length;
		return `${picturesOk} of ${views.length} views match the numbers pixel for pixel (${views.filter((v) => v.wrong).map((v) => `${v.name}: ${v.wrong} of ${v.pixelsCompared} px differ, worst ${v.worstChannelDifference}/255`).join('; ') || 'none differ'}); first field frame ${results.timings.zarrLayerNavigationToFirstFieldFrameMs} ms; animate warming: draw p50 ${frames.draw.p50} ms, p95 ${frames.draw.p95} ms; scripts and styles ${results.sizes.zarrLayerTransfer.scriptsAndStyles.bytes} bytes against ${results.sizes.transfer?.scriptsAndStyles.bytes}`;
	});
} finally {
	await browser.close();
	server.kill();
}

mkdirSync(docsDir, { recursive: true });
writeFileSync(resultsFile, JSON.stringify(results, null, '\t') + '\n');
console.log(`\n${JSON.stringify({ renderer: results.environment.renderer, timings: results.timings, frames: results.frames, sizes: results.sizes, limits: results.limits }, null, 2)}`);
const failed = results.checks.filter((c) => !c.pass);
console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed. Results: ${relative(process.cwd(), resultsFile)}`);
process.exit(failed.length === 0 ? 0 : 1);
