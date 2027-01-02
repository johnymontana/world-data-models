// The warming map against its pack, the session's run and the atlas.
//
// Decode the pack's layers from disk without the app's code. From those layers
// and the region outlines, check the regional means, the legend's area shares
// and the colour every pixel should have for temperature and precipitation.
// Headless Chromium draws with a software rasteriser, so nothing here says
// how fast the map is.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkReload, gatedReload, savedId, savedRecord } from './lib/map-runs.mjs';

/** Largest difference per colour channel, of 255, before a pixel counts as wrong. */
const COLOUR_TOLERANCE = 6;
/** Device pixels between where a cell's edge is drawn and where it belongs; finding it on whole pixels costs half of this. */
const EDGE_TOLERANCE = 1;
/** Warming used for the picture: large enough to exercise the ramp. */
const CHECK_DELTA = 4;
/** °C per °C, or % per °C: what rounding the pack's regional means to six decimals leaves. */
const REGION_TOLERANCE = 2e-6;

// ---- independent readings ---------------------------------------------------

/** Gunzip each chunk and undo the codecs, per the Zarr v3 metadata; no Zarr library. */
export function readPack(appDir) {
	const dir = join(appDir, 'build', 'packs', 'patterns');
	const text = readFileSync(join(dir, 'manifest.json'));
	const manifest = JSON.parse(text);
	for (const { file, sha256 } of manifest.files) {
		if (createHash('sha256').update(readFileSync(join(dir, file))).digest('hex') !== sha256) throw new Error(`${file}: checksum differs from the manifest`);
	}
	const read = (store, name, chunk = 'c/0/0') => {
		const meta = JSON.parse(readFileSync(join(dir, store, name, 'zarr.json')));
		const codec = (kind) => meta.codecs.find((c) => c.name === kind)?.configuration;
		const scale = codec('scale_offset')?.scale;
		const raw = gunzipSync(readFileSync(join(dir, store, name, chunk)));
		if (!scale) return Array.from(raw);
		const { data_type: type, scalar_map: map } = codec('cast_value');
		const [missing] = map?.decode.find(([, value]) => value === 'NaN') ?? [];
		return Array.from({ length: raw.length / 2 }, (_, k) => {
			const step = type === 'uint16' ? raw.readUInt16LE(2 * k) : raw.readInt16LE(2 * k);
			return step === missing ? NaN : step / scale;
		});
	};
	const models = manifest.models.map((m) => m.id);
	const field = (variable, season) => {
		const entry = manifest.fields.find((f) => f.variable === variable && f.season === season);
		const perModel = (name) => models.map((_, k) => read(entry.store, name, `c/${k}/0/0`));
		const out = {
			entry,
			mean: read(entry.store, 'mean'),
			sd: read(entry.store, 'sd'),
			agree: read(entry.store, 'agree'),
			regions: JSON.parse(readFileSync(join(dir, entry.regions))).regions
		};
		if (variable === 'tas') return { ...out, layers: perModel('pattern') };
		const [change, baseline] = [perModel('change'), perModel('baseline')];
		const dry = change[0].map((_, k) => baseline.some((layer) => layer[k] < manifest.dry.threshold_mm_per_day));
		return { ...out, change, baseline, dry, layers: change.map((layer, m) => layer.map((v, k) => (dry[k] ? NaN : (100 * v) / baseline[m][k]))) };
	};
	return {
		manifest,
		sha256: createHash('sha256').update(text).digest('hex'),
		models,
		field,
		// The first view.
		...field('tas', 'annual')
	};
}

const GRID = { nlon: 288, nlat: 180, dlon: 1.25, dlat: 1, lon0: 0.625, lat0: -89.5 };
const cellOf = (lon, lat) => {
	const i = Math.floor((((lon % 360) + 360) % 360) / GRID.dlon);
	const j = Math.min(Math.floor(lat + 90), GRID.nlat - 1);
	return j * GRID.nlon + i;
};

/** For equal steps in latitude and longitude, spherical cell area is proportional to the cosine of the centre latitude. */
function legendShares({ mean, agree }) {
	let dry = 0;
	let wet = 0;
	let hatched = 0;
	for (let j = 0; j < GRID.nlat; j++) {
		const area = Math.cos((GRID.lat0 + j * GRID.dlat) * Math.PI / 180);
		for (let i = 0; i < GRID.nlon; i++) {
			const k = j * GRID.nlon + i;
			if (Number.isNaN(mean[k])) dry += area;
			else {
				wet += area;
				if (agree[k] < 8) hatched += area;
			}
		}
	}
	// The pack rounds shares to four decimals before the page displays whole percentages.
	const percent = (share) => `${(100 * Number(share.toFixed(4))).toFixed(0)}%`;
	return { dry: percent(dry / (dry + wet)), hatched: percent(hatched / wet) };
}

/** Area on the WGS 84 ellipsoid between the equator and a parallel, up to a constant factor (Snyder 1987, eq. 3-12). */
function areaTo(lat) {
	const e2 = 0.0066943799901413165;
	const e = Math.sqrt(e2);
	const s = Math.sin((lat * Math.PI) / 180);
	return (1 - e2) * (s / (1 - e2 * s * s) + Math.atanh(e * s) / e);
}

/**
 * Area-weighted means over the cells whose centre is strictly inside a WKT
 * shape, by winding number. Regions reach ±180 and ±90 in their own
 * coordinates, so the antimeridian and the poles need nothing special.
 */
export function regionMeans(wkt, layers) {
	const rings = [...wkt.matchAll(/\(([^()]+)\)/g)].map((m) => m[1].split(',').map((p) => p.trim().split(/\s+/).map(Number)));
	const sums = layers.map(() => 0);
	let weight = 0;
	let cells = 0;
	for (let j = 0; j < GRID.nlat; j += 1) {
		const y = GRID.lat0 + j;
		const area = areaTo(y + 0.5) - areaTo(y - 0.5);
		for (let i = 0; i < GRID.nlon; i += 1) {
			const east = GRID.lon0 + i * GRID.dlon;
			const x = east > 180 ? east - 360 : east;
			let winding = 0;
			let edge = false;
			for (const ring of rings) {
				for (let k = 1; k < ring.length; k += 1) {
					const [x1, y1] = ring[k - 1];
					const [x2, y2] = ring[k];
					const side = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);
					if (Math.abs(side) < 1e-9 && x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2)) edge = true;
					if (y1 <= y && y2 > y && side > 0) winding += 1;
					if (y1 > y && y2 <= y && side < 0) winding -= 1;
				}
			}
			if (edge || winding === 0) continue;
			cells += 1;
			weight += area;
			layers.forEach((layer, m) => (sums[m] += area * layer[j * GRID.nlon + i]));
		}
	}
	return { cells, means: sums.map((s) => s / weight) };
}

/** Degrees. Where the published outlines do not quite fit, the worst gap between neighbours is 0.0073. */
const BORDER_TOLERANCE = 0.01;

/**
 * Which regions meet, from the outlines alone: a vertex of one lies on an edge
 * of the other, also across the antimeridian. Shapes are drawn out to the
 * poles, so two that reach the same pole meet there.
 */
function meetingRegions(outlines) {
	const shapes = outlines.map(({ key, geom }) => {
		const rings = [...geom.matchAll(/\(([^()]+)\)/g)].map((m) => m[1].split(',').map((p) => p.trim().split(/\s+/).map(Number)));
		const points = rings.flat();
		const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
		return { key, points, edges: rings.flatMap((r) => r.slice(1).map((p, k) => [r[k], p])), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
	});
	const distance = ([x, y], [[x1, y1], [x2, y2]]) => {
		const [dx, dy] = [x2 - x1, y2 - y1];
		const t = Math.min(Math.max(((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1), 0), 1);
		return Math.hypot(x - x1 - t * dx, y - y1 - t * dy);
	};
	const onEdge = (a, b) => [-360, 0, 360].some((turn) => a.points.some(([px, y]) => {
		const x = px + turn;
		const [west, south, east, north] = b.box;
		if (x < west - BORDER_TOLERANCE || x > east + BORDER_TOLERANCE || y < south - BORDER_TOLERANCE || y > north + BORDER_TOLERANCE) return false;
		return b.edges.some((edge) => distance([x, y], edge) < BORDER_TOLERANCE);
	}));
	return shapes.flatMap((a) => shapes.filter((b) => a.key < b.key && (onEdge(a, b) || onEdge(b, a))).map((b) => `${a.key}-${b.key}`)).sort();
}

/** Lines of comma-separated text as objects by column name, with quoted cells. */
function parseCsv(text) {
	const [header, ...lines] = text.trim().split('\r\n').map((line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1]?.replaceAll('""', '"') ?? m[2]));
	return { header, rows: lines.map((cells) => Object.fromEntries(header.map((name, k) => [name, cells[k]]))) };
}

const hexRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** The ramp's colour for a value, apart from the app's ramp code. */
function expectedColour(ramp, value) {
	const t = Math.min(Math.max((value - ramp.domain[0]) / (ramp.domain[1] - ramp.domain[0]), 0), 1) * (ramp.stops.length - 1);
	const lower = Math.min(Math.floor(t), ramp.stops.length - 2);
	const [a, b] = [hexRgb(ramp.stops[lower]), hexRgb(ramp.stops[lower + 1])];
	return a.map((channel, k) => channel + (b[k] - channel) * (t - lower));
}

/** As the page offers them. */
const FIELDS = ['tas', 'pr'].flatMap((variable) => ['annual', 'djf', 'mam', 'jja', 'son'].map((season) => [variable, season]));
const SEASON_TEXT = { annual: 'annual mean', djf: 'December–February', mam: 'March–May', jja: 'June–August', son: 'September–November' };
/** Half the last digit the page shows, and a little. */
const ROUNDING = { tas: 5.01e-3, pr: 5.01e-2 };
/** Pattern × warming, and for rain no lower than −100%. */
const scaled = (variable, pattern, warming) => (variable === 'pr' ? Math.max(-100, pattern * warming) : pattern * warming);
const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const number = (text) => Number(text.replace('−', '-').match(/[-+]?[\d.]+/)[0]);

// ---- the page ----------------------------------------------------------------

const globe = (page, fn, arg) => page.evaluate(`(${fn})(globalThis.__wdm.globe, ${JSON.stringify(arg ?? null)})`);
const shown = async (page, id) => number(await page.getByTestId(id).textContent());
const fieldReady = (page) => page.getByTestId('globe-status').filter({ hasText: 'Field ready.' }).waitFor({ timeout: 60_000 });

/** Wait until the pack, the run and the regions are all on the page. */
async function settled(page) {
	await fieldReady(page);
	await page.locator('[data-testid=run-id]').waitFor({ state: 'attached', timeout: 90_000 });
	await page.waitForFunction(() => globalThis.__wdm?.globe?.regions().length === 58);
	await page.locator('[data-testid=show] option[value=GFDL-ESM4]:not([disabled])').waitFor({ state: 'attached' });
}

/** Choose a variable and season, and wait until they are on the page. */
async function choose(page, variable, season) {
	await page.getByTestId('variable').selectOption(variable);
	await page.getByTestId('season').selectOption(season);
	await arrived(page, variable, season);
}
async function arrived(page, variable, season) {
	await page.waitForFunction(([v, s]) => {
		const { entry } = globalThis.__wdm.globe.shown();
		return entry.variable === v && entry.season === s;
	}, [variable, season]);
	await fieldReady(page);
	await page.locator('[data-testid=show] option[value=GFDL-ESM4]:not([disabled])').waitFor({ state: 'attached' });
}

async function readAt(page, lat, lon) {
	await page.getByTestId('lat').fill(String(lat));
	await page.getByTestId('lon').fill(String(lon));
	await page.getByTestId('read').click();
}

const lookAt = (page, center, zoom) =>
	globe(
		page,
		async (g, camera) => {
			const { map } = g.view;
			map.jumpTo(camera);
			// Ask for a frame even if the camera did not move, so that `idle` is sure to follow.
			map.triggerRepaint();
			await new Promise((resolve) => map.once('idle', resolve));
		},
		{ center, zoom }
	);

/** The map over the whole window with nothing but the field on it, so that every pixel is the field or a gap. */
async function bareGlobe(page) {
	await page.addStyleTag({ content: '.map { position: fixed !important; inset: 0; height: 100vh !important; z-index: 10; border-radius: 0 !important } .maplibregl-control-container { display: none !important }' });
	await globe(page, (g) => {
		g.view.map.resize();
		for (const layer of ['land', 'coastline', 'regions', 'region-halo', 'region']) g.view.map.setLayoutProperty(layer, 'visibility', 'none');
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
			return points.map(([x, y]) => Array.from(data.subarray(4 * (y * bitmap.width + x), 4 * (y * bitmap.width + x) + 3)));
		},
		{ b64: png.toString('base64'), points }
	);
}

/**
 * For pixels of a screenshot, on a regular lattice and around `along`, a list
 * of [lon, lat] landmarks: where each is on the globe and what the field is there.
 */
const describePixels = (page, request) =>
	globe(
		page,
		(g, { stride, along, reach, margin = 0.75 }) => {
			const { map } = g.view;
			const dpr = devicePixelRatio;
			const rect = map.getContainer().getBoundingClientRect();
			const width = Math.round(innerWidth * dpr);
			const height = Math.round(innerHeight * dpr);
			const onGlobe = (x, y) => {
				const point = [(x + 0.5) / dpr - rect.left, (y + 0.5) / dpr - rect.top];
				if (point[0] < 0 || point[1] < 0 || point[0] >= rect.width || point[1] >= rect.height) return null;
				const lngLat = map.unproject(point);
				const back = map.project(lngLat);
				return Math.hypot(back.x - point[0], back.y - point[1]) < 0.25 ? lngLat : null;
			};
			const pixels = [];
			const seen = new Set();
			const add = (x, y) => {
				if (x < 0 || y < 0 || x >= width || y >= height || seen.has(y * width + x)) return;
				seen.add(y * width + x);
				const lngLat = onGlobe(x, y);
				// Stay off the limb, where a pixel is partly sky.
				if (!lngLat || ![-3, 3].every((d) => onGlobe(x + d, y) && onGlobe(x, y + d))) return;
				const here = g.field(lngLat.lng, lngLat.lat);
				const near = (dx, dy) => {
					const at = onGlobe(x + dx, y + dy);
					return at && g.field(at.lng, at.lat);
				};
				// A pixel that straddles two cells has no single right colour when cells are drawn raw.
				const straddles = [[-margin, 0], [margin, 0], [0, -margin], [0, margin]].some((d) => {
					const other = near(...d);
					return !other || other.i !== here.i || other.j !== here.j;
				});
				// Nor, in either rendering, does a pixel on the rim of a hole.
				const rim = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => {
					const other = near(dx, dy);
					return !other || Number.isNaN(other.pattern) !== Number.isNaN(here.pattern);
				}));
				pixels.push({ x, y, lon: lngLat.lng, lat: lngLat.lat, ...here, straddles, rim });
			};
			for (let y = Math.floor(stride / 2); y < height; y += stride) for (let x = Math.floor(stride / 2); x < width; x += stride) add(x, y);
			let landmarks = 0;
			for (const [lng, lat] of along) {
				const p = map.project([lng, lat]);
				// A landmark on the far side projects onto the disc too; keep the ones that are really there.
				if (map.unproject(p).distanceTo({ lng, lat }) > 1000) continue;
				landmarks += 1;
				const x = Math.floor((p.x + rect.left) * dpr);
				const y = Math.floor((p.y + rect.top) * dpr);
				for (let dy = -reach; dy <= reach; dy += 1) for (let dx = -reach; dx <= reach; dx += 1) add(x + dx, y + dy);
			}
			return { pixels, landmarks };
		},
		request
	);

export default async ({ appDir, base, check, expect, newContext, open }) => {
	const disk = readPack(appDir);
	const page = await open('globe');
	const near = (a, b, tolerance, what) => expect(Math.abs(a - b) <= tolerance, `${what}: ${a} against ${b}`);

	/** Compare a view's pixels with the colours their values should have; missing cells must show the background. */
	async function verifyView(p, { name, center, zoom, rawCells, stride = 11, along = [], reach = 4, minLandmarks = 0, margin, variable = 'tas' }) {
		await globe(p, (g, look) => g.view.setLook(look), { delta: CHECK_DELTA, hatching: false, rawCells });
		await lookAt(p, center, zoom);
		const { ramp, colours } = await globe(p, (g, v) => ({ ramp: g.quantities[v].ramp, colours: g.colours }), variable);
		const { pixels, landmarks } = await describePixels(p, { stride, along, reach, margin });
		const seen = await screenshotPixels(p, pixels.map(({ x, y }) => [x, y]));
		const background = hexRgb(colours.ocean);
		const out = { compared: 0, gaps: 0, worst: 0 };
		const wrong = [];
		pixels.forEach((pixel, k) => {
			if (pixel.rim || (rawCells && pixel.straddles)) return;
			const value = rawCells ? pixel.pattern : pixel.interpolated;
			const missing = value === null || Number.isNaN(value);
			const want = missing ? background : expectedColour(ramp, CHECK_DELTA * value);
			const distance = Math.max(...want.map((channel, c) => Math.abs(channel - seen[k][c])));
			out.compared += 1;
			if (missing) out.gaps += 1;
			out.worst = Math.max(out.worst, distance);
			if (distance > COLOUR_TOLERANCE) wrong.push({ lon: pixel.lon, lat: pixel.lat, value, seen: seen[k] });
		});
		const label = `${name}${rawCells ? ' (raw cells)' : ''}`;
		expect(out.compared > 200, `${label}: only ${out.compared} pixels to compare`);
		expect(landmarks >= minLandmarks, `${label}: ${landmarks} landmarks on screen, expected at least ${minLandmarks}`);
		expect(wrong.length === 0, `${label}: ${wrong.length} of ${out.compared} pixels are off by more than ${COLOUR_TOLERANCE}/255, first ${JSON.stringify(wrong.slice(0, 3))}`);
		return { ...out, text: `${label} ${out.compared} px, worst ${out.worst.toFixed(1)}/255` };
	}
	const both = async (p, views) => {
		const done = [];
		for (const rawCells of [false, true]) for (const view of views) done.push(await verifyView(p, { ...view, rawCells }));
		return done;
	};

	// ---- numbers -------------------------------------------------------------

	await check('map-from-run', 'the page starts from the session’s run; year and percentile pick the run’s own numbers', async () => {
		await settled(page);
		const seen = [];
		for (const [year, percentile, column] of [[2050, '50', 2], [2100, '95', 4], [2100, '5', 0]]) {
			await page.getByTestId('year').fill(String(year));
			await page.getByTestId('percentile').selectOption(percentile);
			const want = await page.evaluate(([y, c]) => {
				const { run } = globalThis.__wdm.globe.session.current.get();
				return { scenario: run.scenario.label, value: run.series.warming.bands[c][run.years.indexOf(y)] };
			}, [year, column]);
			expect((await shown(page, 'global')).toFixed(2) === want.value.toFixed(2), `${year} p${percentile}: page ${await shown(page, 'global')}, run ${want.value}`);
			const basis = await page.getByTestId('basis').textContent();
			expect(basis.includes(want.scenario) && basis.includes(String(year)) && basis.includes('1850–1900'), basis);
			seen.push(`${year} p${percentile} ${want.value.toFixed(2)}`);
		}
		return seen.join(', ');
	});

	await check('map-probe', 'the probe shows the pack’s stored value, decoded independently, times the global warming, at the seams, the poles and elsewhere', async () => {
		await page.getByTestId('mode-level').check();
		await page.locator('[data-level="3"]').click();
		const points = [[0.4, 0.2], [0.4, 359.9], [-71.5, 179.9], [-71.5, -179.9], [90, 12], [-90, 300], [89.9, -0.1], [40, 15], [-33.9, 151.2], [78, 40]];
		for (const [lat, lon] of points) {
			await readAt(page, lat, lon);
			const k = cellOf(lon, lat);
			const pattern = disk.mean[k];
			near(await shown(page, 'probe-pattern'), pattern, 5e-4, `pattern at ${lat}, ${lon}`);
			near(await shown(page, 'probe-local'), 3 * pattern, 5.01e-3, `local warming at ${lat}, ${lon}`);
			near(await shown(page, 'probe-sd'), 3 * disk.sd[k], 5.01e-3, `spread at ${lat}, ${lon}`);
			const models = disk.layers.map((layer) => 3 * layer[k]);
			near(await shown(page, 'probe-min'), Math.min(...models), 5.01e-3, 'lowest model');
			near(await shown(page, 'probe-max'), Math.max(...models), 5.01e-3, 'highest model');
			if (Math.abs(lat) === 90) {
				const pole = lat > 0 ? 'ARO' : 'EAN';
				expect((await page.getByTestId('probe-region').textContent()).endsWith(`(${pole})`), `the pole at ${lat} is not in ${pole}`);
				await page.locator(`[data-testid=region][data-key=${pole}]`).waitFor();
			}
			const text = await page.getByTestId('probe').textContent();
			expect(text.includes(`${disk.agree[k]} of 10 within 25% of the mean`), text);
		}
		// Every cell of every layer, not just the chosen ones.
		const sums = await globe(page, async (g) => ({ mean: Array.from(g.shown().mean), last: Array.from((await g.shown().layers())[9]) }));
		const differing = (a, b) => a.reduce((n, v, k) => n + (Math.abs(v - b[k]) < 1e-6 ? 0 : 1), 0);
		expect(differing(sums.mean, disk.mean) === 0 && differing(sums.last, disk.layers[9]) === 0, 'cells differ from the files');
		return `${points.length} points; all ${disk.mean.length} cells of two layers equal the files`;
	});

	await check('map-model', 'choosing one model shows that model’s own pattern', async () => {
		await readAt(page, 78, 40);
		const seen = [];
		for (const model of ['CanESM5', 'MIROC6']) {
			await page.getByTestId('show').selectOption(model);
			const want = disk.layers[disk.models.indexOf(model)][cellOf(40, 78)];
			near(await shown(page, 'probe-pattern'), want, 5e-4, model);
			near((await globe(page, (g) => g.field(40, 78))).pattern, want, 1e-6, `${model}, drawn`);
			expect((await page.getByTestId('provenance').textContent()).includes(`${model}, ssp585`), 'provenance does not name the model');
			seen.push(`${model} ${want}`);
		}
		await page.getByTestId('show').selectOption('mean');
		return seen.join(', ');
	});

	await check('map-seasons-probe', 'for each variable and season the probe shows the pack’s value and spread, decoded independently, and says where it is too dry', async () => {
		const points = [[0.4, 359.9], [-71.5, 179.9], [90, 12], [40, 15], [-33.9, 151.2], [12, 77], [23, 10], [-10, -60]];
		const seen = { values: 0, dry: 0 };
		for (const [variable, season] of FIELDS.slice(1)) {
			await choose(page, variable, season);
			const field = disk.field(variable, season);
			const where = `${variable} ${season}`;
			expect((await page.getByTestId('probe-field').textContent()).endsWith(SEASON_TEXT[season]), `${where}: the probe does not say what it shows`);
			for (const [lat, lon] of points) {
				await readAt(page, lat, lon);
				const k = cellOf(lon, lat);
				if (Number.isNaN(field.mean[k])) {
					expect(field.dry[k] && /too dry/.test(await page.getByTestId('probe-dry').textContent()) && (await page.getByTestId('probe-local').count()) === 0, `${where} at ${lat}, ${lon}: not marked as too dry`);
					seen.dry += 1;
					continue;
				}
				const tolerance = ROUNDING[variable];
				near(await shown(page, 'probe-pattern'), field.mean[k], variable === 'tas' ? 5e-4 : 5.01e-3, `${where}, pattern at ${lat}, ${lon}`);
				near(await shown(page, 'probe-local'), scaled(variable, field.mean[k], 3), tolerance, `${where}, change at ${lat}, ${lon}`);
				near(await shown(page, 'probe-sd'), 3 * field.sd[k], tolerance, `${where}, spread at ${lat}, ${lon}`);
				const models = field.layers.map((layer) => scaled(variable, layer[k], 3));
				near(await shown(page, 'probe-min'), Math.min(...models), tolerance, `${where}, lowest model`);
				near(await shown(page, 'probe-max'), Math.max(...models), tolerance, `${where}, highest model`);
				const text = await page.getByTestId('probe').textContent();
				expect(text.includes(variable === 'tas' ? `${field.agree[k]} of 10 within 25% of the mean` : `${field.agree[k]} of 10 agree on the sign`), text);
				seen.values += 1;
			}
			// Every cell, and not just the chosen ones.
			const all = await globe(page, async (g) => ({ mean: Array.from(g.shown().mean), last: Array.from((await g.shown().layers())[9]) }));
			const differing = (a, b) => a.reduce((n, v, k) => n + (v === null || Number.isNaN(v) ? !Number.isNaN(b[k]) : !(Math.abs(v - b[k]) < 1e-5 * (1 + Math.abs(b[k])))), 0);
			expect(differing(all.mean, field.mean) === 0 && differing(all.last, field.layers[9]) === 0, `${where}: cells differ from the files`);
		}
		expect(seen.dry >= 3 && seen.values > 50, JSON.stringify(seen));
		// One model stays on the map when the season changes.
		await page.getByTestId('show').selectOption('MIROC6');
		await choose(page, 'pr', 'djf');
		await readAt(page, 40, 15);
		near(await shown(page, 'probe-pattern'), disk.field('pr', 'djf').layers[disk.models.indexOf('MIROC6')][cellOf(15, 40)], 5.01e-3, 'MIROC6 in winter');
		near(await shown(page, 'region-mean'), 3 * average(Object.values(disk.field('pr', 'djf').regions.find((r) => r.key === 'MED').means)), ROUNDING.pr, 'the Mediterranean in winter');
		await page.getByTestId('show').selectOption('mean');
		await choose(page, 'tas', 'annual');
		return `${seen.values} values and ${seen.dry} dry points; all cells of two layers of nine fields equal the files`;
	});

	await check('map-regions', `regional means of both variables in every season equal an independent computation from the outlines and the layers, within ${REGION_TOLERANCE} per °C`, async () => {
		const outlines = await page.evaluate(async () => (await globalThis.__wdm.globe.query('MATCH (r:Region) RETURN r.key AS key, r.geom AS geom')));
		expect(outlines.length === 58, `${outlines.length} regions`);
		const fields = FIELDS.map(([variable, season]) => ({ name: `${variable} ${season}`, variable, ...disk.field(variable, season) }));
		// One pass over the cells for all layers: a model's pattern, or its change and then its baseline.
		const layers = fields.flatMap((f) => (f.variable === 'tas' ? f.layers : [...f.change, ...f.baseline]));
		let worst = { difference: 0 };
		let cells = 0;
		let compared = 0;
		const dry = Object.fromEntries(fields.map((f) => [f.name, 0]));
		for (const { key, geom } of outlines) {
			const mine = regionMeans(geom, layers);
			cells += mine.cells;
			let at = 0;
			for (const field of fields) {
				const packed = field.regions.find((r) => r.key === key);
				expect(mine.cells === packed.cells, `${key}: ${mine.cells} cells here, ${packed.cells} in the pack`);
				const first = mine.means.slice(at, at + 10);
				const second = field.variable === 'pr' ? mine.means.slice(at + 10, at + 20) : null;
				at += second ? 20 : 10;
				if (second?.some((v) => v < disk.manifest.dry.threshold_mm_per_day)) {
					dry[field.name] += 1;
					expect(disk.models.every((m) => packed.means[m] === null), `${key}, ${field.name}: too dry, but the pack has a percentage`);
					continue;
				}
				first.forEach((value, m) => {
					const difference = Math.abs((second ? (100 * value) / second[m] : value) - packed.means[disk.models[m]]);
					expect(packed.means[disk.models[m]] !== null, `${key}, ${field.name}: no mean in the pack`);
					compared += 1;
					if (difference > worst.difference) worst = { key, field: field.name, model: disk.models[m], difference };
				});
			}
		}
		expect(worst.difference < REGION_TOLERANCE, JSON.stringify(worst));
		const left = Object.entries(dry).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`);
		return `58 regions, 10 models, 10 fields, ${cells} cells, ${compared} means; worst ${worst.difference.toExponential(1)} (${worst.key}, ${worst.field}, ${worst.model}); too dry: ${left.join(', ')}`;
	});

	await check('map-table', 'the table ranks all regions by the pack’s means at the chosen warming, and the CSV holds the same numbers for every model', async () => {
		const want = disk.regions.map((r) => ({ key: r.key, values: disk.models.map((m) => 3 * r.means[m]) })).sort((a, b) => average(b.values) - average(a.values));
		const rows = await page.locator('[data-testid=region-table] tbody tr').evaluateAll((all) => all.map((tr) => ({ key: tr.dataset.key, cells: [...tr.querySelectorAll('td.num')].map((td) => td.textContent) })));
		expect(rows.length === 58 && rows.map((r) => r.key).join() === want.map((r) => r.key).join(), 'wrong regions or order');
		rows.forEach((row, k) => {
			const { values } = want[k];
			const mean = average(values);
			const expected = [k + 1, mean, Math.sqrt(average(values.map((v) => (v - mean) ** 2))), Math.min(...values), Math.max(...values)];
			expected.forEach((v, c) => near(number(row.cells[c]), v, 5.01e-3, `${row.key}, column ${c}`));
		});
		const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv').click()]);
		const file = parseCsv(readFileSync(await download.path(), 'utf8'));
		expect(file.rows.length === 58 && !file.header.some((name) => disk.models.includes(name)), `${file.rows.length} rows; ${file.header}`);
		file.rows.forEach((row, k) => {
			expect(row.region === want[k].key && row.name !== row.region && /^(Land|Ocean|Land-Ocean)$/.test(row.surface), JSON.stringify(row));
			near(Number(row.local_warming_degC), average(want[k].values), 5.01e-5, row.region);
			disk.models.forEach((m, n) => near(Number(row[`${m}_pattern_scaled_degC`]), want[k].values[n], 5.01e-5, `${row.region}, ${m}`));
			expect(/^emulated by pattern scaling \(ssp585/.test(row.kind) && /^none/.test(row.fair_run), `${row.kind}; ${row.fair_run}`);
			expect(row.pattern_pack === 'patterns' && row.pattern_pack_sha256 === disk.sha256 && row.pattern_licence === disk.manifest.licence, JSON.stringify(row));
			expect(/CMIP6.*reference regions.*DOIs: http\S+\/packs\/patterns\/manifest\.json$/.test(row.pattern_attribution), row.pattern_attribution);
		});
		const inputs = disk.manifest.sources.filter((s) => s.variable === 'tas' || s.bundle_sha256);
		expect(file.rows.every((row) => row.pattern_attribution.includes(disk.manifest.attribution) &&
			inputs.every((s) => row.pattern_sources.includes(s.attribution))), 'missing temperature or region citation');
		expect(file.rows.every((row) => [row.fair_pack_sha256, row.fair_sources, row.fair_licences, row.fair_attribution].every((s) => s === '')), 'a fixed level claims FaIR inputs');
		return `warmest ${want[0].key} ${average(want[0].values).toFixed(2)} °C, least ${want.at(-1).key} ${average(want.at(-1).values).toFixed(2)} °C at 3 °C`;
	});

	await check('map-tables', 'for every variable and season the legend gives the area shares from the grid and the table gives the pack’s numbers in order, dry regions last', async () => {
		const seen = [];
		for (const [variable, season] of FIELDS) {
			await choose(page, variable, season);
			const field = disk.field(variable, season);
			const { regions } = field;
			const { dry, hatched } = legendShares(field);
			const notes = (await page.getByTestId('legend').locator('p:visible').allInnerTexts()).map((s) => s.trim());
			const area = variable === 'pr' ? 'area with a value' : 'globe';
			expect(notes.some((n) => n.startsWith('Hatched:') && n.includes(`(${hatched} of the ${area})`)), `${variable} ${season}: expected ${hatched} hatched, saw ${notes}`);
			const gap = notes.find((n) => n.startsWith('No colour:'));
			expect(variable === 'pr' ? gap?.includes(`(${dry} of the globe)`) : !gap, `${variable} ${season}: expected ${dry} dry, saw ${notes}`);
			const caption = await page.locator('[data-testid=region-table] caption').textContent();
			expect(caption.includes(SEASON_TEXT[season]) && caption.includes(variable === 'pr' ? 'precipitation, % of 1995–2014' : 'warming'), caption);
			const value = (r) => scaled(variable, average(disk.models.map((m) => r.means[m])), 3);
			const wet = regions.filter((r) => r.means[disk.models[0]] !== null).sort((a, b) => value(b) - value(a));
			const rows = await page.locator('[data-testid=region-table] tbody tr').evaluateAll((all) => all.map((tr) => ({ key: tr.dataset.key, cells: [...tr.querySelectorAll('td.num')].map((td) => td.textContent) })));
			expect(rows.length === 58 && rows.slice(0, wet.length).map((r) => r.key).join() === wet.map((r) => r.key).join(), `${variable} ${season}: wrong regions or order`);
			wet.forEach((region, k) => {
				const values = disk.models.map((m) => 3 * region.means[m]);
				const mean = average(values);
				const limited = values.map((v) => (variable === 'pr' ? Math.max(v, -100) : v));
				const expected = [k + 1, value(region), Math.sqrt(average(values.map((v) => (v - mean) ** 2))), Math.min(...limited), Math.max(...limited)];
				expected.forEach((v, c) => near(number(rows[k].cells[c]), v, ROUNDING[variable], `${variable} ${season}, ${region.key}, column ${c}`));
			});
			expect(rows.slice(wet.length).every((r) => r.cells[0] === '–' && r.cells[1] === 'too dry'), `${variable} ${season}: a dry region has a number`);
			seen.push(`${variable} ${season}: ${wet[0].key} ${value(wet[0]).toFixed(1)}, ${hatched} hatched, ${dry} dry`);
		}
		await choose(page, 'pr', 'jja');
		const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv').click()]);
		expect(download.suggestedFilename() === 'regional-precipitation-jja.csv', download.suggestedFilename());
		const file = parseCsv(readFileSync(await download.path(), 'utf8'));
		const { regions } = disk.field('pr', 'jja');
		expect(file.rows.length === 58 && !file.header.some((name) => /degC$/.test(name) && name !== 'global_warming_degC'), file.header.join());
		const sources = disk.manifest.sources.filter((s) => s.model || s.bundle_sha256);
		expect(file.rows.every((row) => sources.every((s) => row.pattern_sources.includes(s.attribution))), 'missing rainfall, temperature or region citation');
		for (const row of file.rows) {
			const { means } = regions.find((r) => r.key === row.region);
			expect(row.variable === 'pr' && row.season === 'jja', JSON.stringify(row));
			for (const m of disk.models) {
				const text = row[`${m}_pattern_scaled_percent`];
				if (means[m] === null) expect(text === '' && row.local_precipitation_change_percent === '', `${row.region} has a number`);
				else near(Number(text), scaled('pr', means[m], 3), 5.01e-5, `${row.region}, ${m}`);
			}
		}
		await choose(page, 'tas', 'annual');
		return seen.join(', ');
	});

	await check('map-dry-region', 'ARP is too dry for a precipitation percentage over the whole year and in June–August', async () => {
		await fieldReady(page);
		const panel = page.locator('[data-testid=region][data-key=ARP][data-selected=true]');
		try {
			await choose(page, 'pr', 'annual');
			await page.locator('[data-testid=region-table] tr[data-key=ARP] button').click();
			const annual = await panel.getByTestId('region-dry').innerText();
			expect(/too dry.*whole year/i.test(annual) && !/season/i.test(annual), `ARP annual: ${annual}`);
			await choose(page, 'pr', 'jja');
			const jja = await panel.getByTestId('region-dry').innerText();
			expect(/too dry.*this season/i.test(jja), `ARP June–August: ${jja}`);
		} finally {
			await choose(page, 'tas', 'annual');
		}
	});

	await check('map-scaling-error', 'the page says that precipitation scales less well than temperature, and gives the pack’s error for each variable and season', async () => {
		const rows = await page.locator('[data-testid=scaling-table] tbody tr').evaluateAll((all) => all.map((tr) => ({ field: tr.dataset.field, cells: [...tr.querySelectorAll('td.num')].map((td) => td.textContent) })));
		expect(rows.map((r) => r.field).join() === FIELDS.map((f) => f.join('-')).join(), JSON.stringify(rows));
		const share = {};
		disk.manifest.fields.forEach(({ variable, season, scaling_error: e }, k) => {
			const want = [e.regions, e.mean_of_models.error, e.mean_of_models.change, e.one_model.error, e.one_model.change];
			want.forEach((v, c) => near(number(rows[k].cells[c]), v, ROUNDING[variable], `${variable} ${season}, column ${c}`));
			share[`${variable} ${season}`] = e.mean_of_models.error / e.mean_of_models.change;
		});
		for (const season of Object.keys(SEASON_TEXT)) expect(share[`pr ${season}`] > share[`tas ${season}`], `${season}: precipitation does not scale less well: ${JSON.stringify(share)}`);
		const said = await page.getByTestId('scaling-says').innerText();
		const percent = (name) => `${(100 * share[name]).toFixed(0)}%`;
		expect(/Precipitation scales less well than temperature/.test(said) && said.includes(`${percent('pr annual')} of the change in precipitation`) && said.includes(`${percent('tas annual')} of the change in temperature`), said);
		await choose(page, 'pr', 'jja');
		const here = await page.getByTestId('scaling-here').innerText();
		const e = disk.field('pr', 'jja').entry.scaling_error.mean_of_models;
		expect(here.includes(`${e.error.toFixed(1)}%`) && here.includes(`${e.change.toFixed(1)}%`) && here.includes('June–August'), here);
		await choose(page, 'tas', 'annual');
		return said;
	});

	await check('map-borders', 'the atlas graph records a shared border exactly where two outlines meet, the circumpolar regions included', async () => {
		const ask = (cypher) => page.evaluate((q) => globalThis.__wdm.globe.query(q), cypher);
		const graph = (await ask('MATCH (a:Region)-[:TOUCHES]-(b:Region) WHERE a.key < b.key RETURN DISTINCT a.key AS a, b.key AS b')).map(({ a, b }) => `${a}-${b}`).sort();
		const shapes = meetingRegions(await ask('MATCH (r:Region) RETURN r.key AS key, r.geom AS geom'));
		const only = (a, b) => a.filter((pair) => !b.includes(pair));
		expect(graph.join() === shapes.join(), `only in the graph: ${only(graph, shapes)}; only in the outlines: ${only(shapes, graph)}`);
		return `${graph.length} pairs`;
	});

	await check('map-neighbours', 'choosing a region lists the neighbours the atlas graph records, with the values of the layer on the map', async () => {
		await page.locator('[data-testid=region-table] tr[data-key=MED] button').click();
		const list = page.locator('[data-testid=region][data-key=MED] [data-testid=neighbours]');
		await list.waitFor();
		const keys = await list.getByRole('button').evaluateAll((all) => all.map((b) => b.dataset.key));
		const graph = await page.evaluate(async () => (await globalThis.__wdm.globe.query('MATCH (r:Region)-[:TOUCHES]-(:Region {key: "MED"}) RETURN DISTINCT r.key AS key')).map((r) => r.key));
		expect(keys.length > 0 && [...keys].sort().join() === graph.sort().join(), `${keys} against ${graph}`);
		const means = (key) => disk.regions.find((r) => r.key === key).means;
		const neighbour = async (key) => number(await list.locator('li', { has: page.locator(`[data-key=${key}]`) }).locator('.num').textContent());
		near(await shown(page, 'region-value'), 3 * average(Object.values(means('MED'))), 5.01e-3, 'MED');
		near(await neighbour('SAH'), 3 * average(Object.values(means('SAH'))), 5.01e-3, 'SAH beside MED');
		expect(/mean of 10 models/.test(await page.getByTestId('neighbours-of').textContent()), 'neighbours are not labelled');
		// With one model on the map, the headline and the neighbours are both that model's.
		await page.getByTestId('show').selectOption('CanESM5');
		near(await shown(page, 'region-value'), 3 * means('MED').CanESM5, 5.01e-3, 'MED in CanESM5');
		near(await shown(page, 'region-mean'), 3 * average(Object.values(means('MED'))), 5.01e-3, 'MED, all models');
		near(await neighbour('SAH'), 3 * means('SAH').CanESM5, 5.01e-3, 'SAH in CanESM5');
		expect(/CanESM5/.test(await page.getByTestId('neighbours-of').textContent()), 'neighbours are not labelled with the model');
		await page.getByTestId('show').selectOption('mean');
		await list.locator('[data-key=SAH]').click();
		await page.locator('[data-testid=region][data-key=SAH]').waitFor();
		await readAt(page, 89, 0);
		await page.locator('[data-testid=region][data-key=ARO] [data-testid=neighbours] [data-key=GIC]').waitFor();
		return `MED touches ${keys.join(', ')}`;
	});

	await check('map-provenance', 'the disclosure names the pack by checksum, both DOIs of every model and the run’s id in the registry', async () => {
		await page.getByTestId('mode-run').check();
		expect((await page.getByTestId('pack-hash').textContent()) === disk.sha256, 'pack checksum');
		const text = await page.getByTestId('provenance').textContent();
		const missing = disk.manifest.sources.filter((s) => s.model && s.variable === 'tas' && !(text.includes(s.doi) && text.includes(s.version)));
		expect(missing.length === 0, `not named: ${missing.map((s) => s.doi)}`);
		expect(!/(historical|ssp585), pr\b/.test(text), 'the temperature map names precipitation as a source');
		await choose(page, 'pr', 'annual');
		const both = await page.getByTestId('provenance').textContent();
		expect(disk.manifest.sources.every((s) => !s.model || both.includes(`${s.model}, ${s.experiment}, ${s.variable}`)), 'a source of the percentages is not named');
		await choose(page, 'tas', 'annual');
		const id = await savedId(page);
		const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('csv').click()]);
		const { rows } = parseCsv(readFileSync(await download.path(), 'utf8'));
		const bytes = readFileSync(join(appDir, '..', 'packs', 'scenarios', 'manifest.json'));
		const checksum = createHash('sha256').update(bytes).digest('hex');
		const { files } = JSON.parse(bytes.toString('utf8'));
		for (const row of rows) {
			expect(row.fair_pack_sha256 === checksum, 'wrong scenario pack');
			expect(row.fair_licences.includes('share-alike') && row.fair_licences.includes('some inputs have no named licence'), 'missing restrictions');
			for (const file of files) {
				if (file.scenario && file.scenario !== 'ssp245') {
					expect(!row.fair_sources.includes(file.path), `an unused scenario is credited: ${file.path}`);
					continue;
				}
				expect(row.fair_licences.includes(file.path) && row.fair_attribution.includes(file.attribution), `missing terms or attribution for ${file.path}`);
				expect(row.fair_sources.includes(file.path) && [file.source].flat().every((s) => row.fair_sources.includes(s.url)), `missing source of ${file.path}`);
			}
		}
		expect(rows.every((r) => r.fair_run === id && r.basis.includes('SSP2-4.5')), JSON.stringify(rows[0]));
		const record = await savedRecord(page, id);
		expect(record?.id === id && record.stored && record.scenario.id === 'ssp245' && record.model.crate === 'wdm-fair', JSON.stringify(record));
		// The same inputs are the same run: a reload finds it instead of recording another.
		await page.reload();
		await checkReload(page, record, settled);
		return `run ${id.slice(0, 8)}, 20 DOIs`;
	});

	await check('map-workspace-reload', 'the original run survives handoff and a worker holding the workspace files before FaIR starts writing', () =>
		gatedReload({ open, newContext, settled }));

	await check('map-follows-session', 'when the session runs another scenario, the number, the table and the globe’s colours change with it', async () => {
		await page.getByTestId('year').fill('2100');
		const state = async () => {
			await lookAt(page, [40, 70], 2);
			const box = await page.getByTestId('map').boundingBox();
			const at = await globe(page, (g) => g.view.map.project([60, 62]));
			// Measured with hatching off, away from lines.
			const [colour] = await screenshotPixels(page, [[Math.floor(box.x + at.x), Math.floor(box.y + at.y)]]);
			return { global: await shown(page, 'global'), first: number(await page.locator('[data-testid=region-table] tbody tr td.num').nth(1).textContent()), colour };
		};
		await page.getByTestId('hatching').uncheck();
		await page.getByTestId('outlines').uncheck();
		await page.getByTestId('map').scrollIntoViewIfNeeded();
		const before = await state();
		const value = await page.evaluate(async () => {
			const run = await globalThis.__wdm.globe.session.select({ scenario: 'ssp585' });
			return run.series.warming.bands[2][run.years.indexOf(2100)];
		});
		await page.getByTestId('basis').filter({ hasText: 'SSP5-8.5' }).waitFor();
		const after = await state();
		near(after.global, value, 5.01e-3, 'global warming');
		near(after.first, value * average(Object.values(disk.regions.find((r) => r.key === 'ARO').means)), 5.01e-3, 'the Arctic Ocean');
		const pattern = (await globe(page, (g) => g.field(60, 62))).interpolated;
		const ramp = await globe(page, (g) => g.quantities.tas.ramp);
		for (const s of [before, after]) {
			const want = expectedColour(ramp, s.global * pattern);
			expect(want.every((c, k) => Math.abs(c - s.colour[k]) <= COLOUR_TOLERANCE), `colour ${s.colour}, expected ${want.map(Math.round)}`);
		}
		expect(/stress test.*not business as usual/.test(await page.getByTestId('basis').textContent()), 'SSP5-8.5 is not marked as a stress test');
		return `2100 median ${before.global} → ${after.global} °C; colour ${before.colour} → ${after.colour}`;
	});

	// ---- controls --------------------------------------------------------------

	await check('map-controls', 'sliders have names and spoken values with units, the live values stay quiet, and Play has one way of saying its state', async () => {
		const year = page.getByRole('slider', { name: 'Year', exact: true });
		expect(/^2100, \+[\d.]+ °C global warming$/.test(await year.getAttribute('aria-valuetext')), await year.getAttribute('aria-valuetext'));
		expect((await page.getByTestId('year-value').getAttribute('aria-live')) === 'off', 'the year is announced while playing');
		await year.fill('2000');
		await page.getByRole('button', { name: 'Play', exact: true }).click();
		const pause = page.getByRole('button', { name: 'Pause', exact: true });
		expect((await pause.getAttribute('aria-pressed')) === null, 'aria-pressed beside a changing label');
		await page.waitForFunction(() => Number(document.querySelector('[data-testid=year]').value) > 2003);
		await pause.click();
		await page.getByTestId('mode-level').check();
		const level = page.getByRole('slider', { name: 'Global warming level', exact: true });
		await page.getByRole('button', { name: '1.5 °C' }).click();
		expect((await level.getAttribute('aria-valuetext')) === '1.5 °C' && (await page.getByTestId('delta-value').textContent()) === '1.5 °C', 'preset');
		await level.press('ArrowRight');
		expect((await shown(page, 'global')) === 1.6, 'arrow key');
	});

	await check('map-keyboard-fields', 'variable and season work by keyboard alone, and pressing on faster than the data arrives ends on the last choice', async () => {
		await page.getByRole('combobox', { name: 'Variable', exact: true }).focus();
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Tab');
		const focused = await page.evaluate(() => document.activeElement.dataset.testid);
		expect(focused === 'season', `Tab goes from the variable to ${focused}`);
		for (let k = 0; k < 4; k += 1) await page.keyboard.press('ArrowDown');
		await arrived(page, 'pr', 'son');
		const caption = await page.locator('[data-testid=region-table] caption').textContent();
		expect(/precipitation.*September–November/.test(caption), caption);
		expect(/precipitation, September–November, % of the 1995–2014 mean/.test(await page.getByTestId('legend').textContent()), 'the legend does not follow');
		await choose(page, 'tas', 'annual');
	});

	await check('map-keyboard-probe', 'a position typed and entered is read, and announced', async () => {
		await page.getByTestId('lat').fill('40');
		await page.getByTestId('lon').fill('15');
		await page.getByTestId('lon').press('Enter');
		const said = await page.getByRole('status').filter({ hasText: 'local warming' }).textContent();
		near(number(said.split('local warming')[1]), 1.6 * disk.mean[cellOf(15, 40)], 5.01e-3, 'announced value');
		expect(/Mediterranean/.test(said), said);
		return said;
	});

	await check('map-hover', 'the pointer reads the cell under it, and off the globe the reading clears', async () => {
		await page.getByTestId('unpin').click();
		await page.getByTestId('map').scrollIntoViewIfNeeded();
		await lookAt(page, [10, 25], 2);
		const box = await page.getByTestId('map').boundingBox();
		const target = await globe(page, (g) => g.view.map.project([20, 10]));
		// Mouse events carry whole window pixels.
		const [x, y] = [Math.round(box.x + target.x), Math.round(box.y + target.y)];
		await page.mouse.move(x, y);
		await page.locator('[data-testid=region][data-selected=false]').waitFor();
		const here = await globe(page, (g, p) => g.view.map.unproject([p.x, p.y]), { x: x - box.x, y: y - box.y });
		near(await shown(page, 'probe-pattern'), disk.mean[cellOf(here.lng, here.lat)], 5e-4, 'pattern');
		await page.mouse.move(box.x + 4, box.y + 4);
		await page.getByTestId('probe').filter({ hasText: 'Move over the globe' }).waitFor();
	});

	await check('map-legend', 'each legend label is centred where the ramp has its value, and the ends stay inside', async () => {
		for (const [variable, show] of [['tas', 'mean'], ['tas', 'sd'], ['pr', 'mean'], ['pr', 'sd']]) {
			await choose(page, variable, 'annual');
			await page.getByTestId('show').selectOption(show);
			const { ramp, ticks } = await page.getByTestId('legend').evaluate((figure) => {
				const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, centre: (r.left + r.right) / 2 }; };
				return { ramp: box(figure.querySelector('.ramp')), ticks: [...figure.querySelectorAll('[data-value]')].map((el) => ({ value: Number(el.dataset.value), ...box(el) })) };
			});
			const [low, high] = [ticks[0].value, ticks.at(-1).value];
			for (const tick of ticks.slice(1, -1)) near(tick.centre, ramp.left + ((tick.value - low) / (high - low)) * (ramp.right - ramp.left), 1, `${show}: label ${tick.value}`);
			near(ticks[0].left, ramp.left, 1, 'first label');
			near(ticks.at(-1).right, ramp.right, 1, 'last label');
		}
		await page.getByTestId('show').selectOption('mean');
		await choose(page, 'tas', 'annual');
	});

	await check('map-says', 'the page states the reference periods, that the field is emulated, the placeholder basemap and the grid without float noise', async () => {
		const text = await page.locator('main').innerText();
		for (const part of ['above 1850–1900', '1995–2014 and 2081–2100', 'Emulated (pattern scaling', 'placeholder', 'SSP5-8.5, a stress test']) expect(text.includes(part), `missing: ${part}`);
		for (const [href, label] of [
			['https://doi.org/10.1007/s10584-013-1032-9', 'Tebaldi and Arblaster'],
			['https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_Atlas.pdf#page=21', 'Atlas.1, approach B']
		]) {
			const link = page.locator(`main a[href="${href}"]`);
			expect((await link.textContent()).includes(label), href);
			expect((await link.locator('..').textContent()).includes('read 1 January 2027'), `no reading date for ${href}`);
		}
		expect((await page.getByTestId('grid-step').textContent()) === '1.25° × 1°', await page.getByTestId('grid-step').textContent());
		expect((await page.locator('.maplibregl-ctrl-attrib').textContent()).includes('placeholder'), 'attribution');
	});

	// ---- pictures: two device pixels per CSS pixel, nothing over the field -------

	const shots = await open('globe', { context: await newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }) });
	await settled(shots);
	await bareGlobe(shots);
	const meridian = (lon) => Array.from({ length: 341 }, (_, k) => [lon, -85 + k * 0.5]);

	await check('map-pixels', 'pixels have the colours their values should have, smooth and as raw cells', async () => {
		const views = await both(shots, [
			{ name: 'Africa and Europe', center: [15, 30], zoom: 2.1 },
			{ name: 'Pacific', center: [-150, -10], zoom: 2.1 }
		]);
		return views.map((v) => v.text).join('; ');
	});

	await check('map-seams', 'no gap and no doubled column at ±180° or at 0°, where the grid wraps', async () => {
		const views = await both(shots, [
			{ name: 'antimeridian', center: [180, 0], zoom: 2.4, along: meridian(180), minLandmarks: 200 },
			{ name: 'antimeridian, close', center: [180, -71.5], zoom: 5.5, along: meridian(180), reach: 8, minLandmarks: 20 },
			{ name: 'Greenwich', center: [0, 10], zoom: 2.4, along: meridian(0), minLandmarks: 200 },
			{ name: 'Greenwich, close', center: [0, 51.5], zoom: 5.5, along: meridian(0), reach: 8, minLandmarks: 20 }
		]);
		expect(views.every((v) => v.gaps === 0), 'background shows through at a seam');
		return views.map((v) => v.text).join('; ');
	});

	await check('map-poles', 'both poles are filled, seen from the side and from straight above', async () => {
		// Close in, MapLibre keeps the centre short of the pole; at zoom 1 it is on it, as after typing latitude 90.
		await lookAt(shots, [30, 90], 1);
		expect((await globe(shots, (g) => g.view.map.getCenter().lat)) > 89.5, 'the map does not look down on the pole');
		const views = await both(shots, [['North Pole', 90, 80], ['South Pole', -90, 80], ['over the North Pole', 90, 90, 1], ['over the South Pole', -90, 90, 1]].map(([name, lat, from, zoom = 3.6]) => {
			const ring = (off) => Array.from({ length: 72 }, (_, k) => [k * 5, lat - Math.sign(lat) * off]);
			return { name, center: [30, Math.sign(lat) * from], zoom, along: [[0, lat], ...ring(0.3), ...ring(1.2)], reach: 3, minLandmarks: 145 };
		}));
		expect(views.every((v) => v.gaps === 0), 'background shows through at a pole');
		return views.map((v) => v.text).join('; ');
	});

	await check('map-closest', `at the closest zoom the map allows, and three levels beyond, cell edges are within ${EDGE_TOLERANCE} device pixel of their coordinates`, async () => {
		await lookAt(shots, [12.5, 42], 14);
		const zoom = await globe(shots, (g) => g.view.map.getZoom());
		expect(zoom === 8, `the map went to zoom ${zoom}`);
		const views = await both(shots, [
			{ name: 'corner of four cells', center: [12.5, 42], zoom: 8 },
			{ name: 'corner at high latitude', center: [-178.75, 71], zoom: 8 }
		]);

		// A checkerboard, so that every cell edge is a jump between blue and red.
		await globe(shots, (g, look) => {
			const { nlon } = g.pack.grid;
			g.view.setLook(look);
			g.view.layer.setData(g.shown().mean.map((_, k) => (((k % nlon) + Math.floor(k / nlon)) % 2 ? 2 : -2)));
			g.view.map.setMaxZoom(11);
		}, { delta: CHECK_DELTA, hatching: false, rawCells: true });
		const REACH = 14;
		let worst = 0;
		let edges = 0;
		for (const zoom of [8, 11]) {
			for (const [lon, lat] of [[12.5, 42], [-178.75, 71], [101.25, -33], [0, 1]]) {
				const off = 0.3 * 2 ** (8 - zoom);
				await lookAt(shots, [lon + 0.1 * off, lat + 0.1 * off], zoom);
				// The map's own, double precision place on screen for the edges around this corner, each crossed beside it.
				const probes = await globe(shots, (g, { lon, lat, off }) => [-1, 0, 1].flatMap((n) => [off, -off].flatMap((d) => [
					{ across: [1, 0], at: g.view.map.project([lon + n * 1.25, lat + d]) },
					{ across: [0, 1], at: g.view.map.project([lon + d, lat + n]) }
				])).map(({ across, at }) => ({ across, at: [at.x * 2, at.y * 2], x: Math.round(at.x * 2), y: Math.round(at.y * 2) }))
					.filter(({ x, y }) => x > 30 && y > 30 && x < innerWidth * 2 - 30 && y < innerHeight * 2 - 30), { lon, lat, off });
				const points = probes.flatMap(({ across: [dx, dy], x, y }) => Array.from({ length: 2 * REACH + 1 }, (_, k) => [x + dx * (k - REACH), y + dy * (k - REACH)]));
				const seen = await screenshotPixels(shots, points);
				probes.forEach(({ across, at, x, y }, n) => {
					const red = seen.slice(n * (2 * REACH + 1), (n + 1) * (2 * REACH + 1)).map(([r, , b]) => r > b);
					const jumps = red.flatMap((v, k) => (k > 0 && v !== red[k - 1] ? [k - REACH] : []));
					const where = `zoom ${zoom}, ${lon}, ${lat}, edge at ${at}`;
					expect(jumps.length === 1, `${where}: ${jumps.length} jumps in colour`);
					const distance = Math.abs(jumps[0] + (across[0] ? x - at[0] : y - at[1]));
					expect(distance <= EDGE_TOLERANCE, `${where}: drawn ${distance.toFixed(2)} device pixels away`);
					worst = Math.max(worst, distance);
					edges += 1;
				});
			}
		}
		expect(edges >= 40, `only ${edges} edges`);
		await globe(shots, (g) => {
			g.view.map.setMaxZoom(8);
			g.view.layer.setData(g.shown().mean, g.shown().disagree);
		});
		return `${edges} edges, worst ${worst.toFixed(2)} px; ${views.map((v) => v.text).join('; ')}`;
	});

	await check('map-missing', 'missing cells show the background and do not bleed into their neighbours', async () => {
		await globe(shots, (g) => {
			const { nlon } = g.pack.grid;
			globalThis.__kept = g.shown().mean.slice();
			// A block across the grid's seam, and one lone cell. The probe reads the same array the layer draws.
			for (let j = 100; j <= 112; j += 1) for (let i = -6; i <= 9; i += 1) g.shown().mean[j * nlon + ((i + nlon) % nlon)] = NaN;
			g.shown().mean[120 * nlon + 20] = NaN;
			g.view.layer.setData(g.shown().mean);
		});
		const views = await both(shots, [{ name: 'hole across the seam', center: [3, 20], zoom: 4.6, stride: 5 }]);
		expect(views.every((v) => v.gaps > 2000), `gap pixels: ${views.map((v) => v.gaps)}`);
		await globe(shots, (g) => {
			g.shown().mean.set(globalThis.__kept);
			g.view.layer.setData(g.shown().mean, g.shown().disagree);
		});
		return views.map((v) => `${v.text}, ${v.gaps} gap px`).join('; ');
	});

	/** Count the pixels with a hatch line, inside cells to hatch and inside the others. */
	async function verifyHatching(variable, season) {
		await globe(shots, (g, look) => g.view.setLook(look), { delta: CHECK_DELTA, hatching: true, rawCells: true });
		await lookAt(shots, [-20, 50], 3);
		const ramp = await globe(shots, (g, v) => g.quantities[v].ramp, variable);
		const { agree } = disk.field(variable, season);
		const { pixels } = await describePixels(shots, { stride: 7, along: [], reach: 0, margin: 1.5 });
		// Away from cell edges by more than the pixel by which the drawn mesh can be off near the limb:
		// neighbours differ little in colour but fully in hatching.
		const inside = pixels.filter((p) => !p.straddles && p.pattern !== null && !Number.isNaN(p.pattern));
		const seen = await screenshotPixels(shots, inside.map(({ x, y }) => [x, y]));
		const counts = { marked: [0, 0], plain: [0, 0] };
		inside.forEach((p, k) => {
			const want = expectedColour(ramp, CHECK_DELTA * p.pattern);
			const lined = want.some((c, n) => Math.abs(c - seen[k][n]) > COLOUR_TOLERANCE);
			const group = counts[agree[p.j * GRID.nlon + p.i] < 8 ? 'marked' : 'plain'];
			group[0] += 1;
			if (lined) group[1] += 1;
		});
		const share = counts.marked[1] / counts.marked[0];
		expect(counts.plain[0] > 1000 && counts.plain[1] === 0, `${counts.plain[1]} of ${counts.plain[0]} pixels hatched where models agree`);
		expect(counts.marked[0] > 1000 && share > 0.2 && share < 0.45, `lines cover ${share} of ${counts.marked[0]} pixels where models disagree`);
		return `${variable} ${season}: ${counts.marked[0]} px in disagreeing cells, ${Math.round(share * 100)}% of them on a line; none of ${counts.plain[0]} elsewhere`;
	}

	await check('map-hatching', 'hatching marks exactly the cells where fewer than 8 of 10 models are near the mean', () => verifyHatching('tas', 'annual'));

	await check('map-precipitation-pixels', 'precipitation has its own ramp, its pixels have the colours their values should have, dry cells show the background, and hatching marks exactly the cells where fewer than 8 of 10 models agree on the sign', async () => {
		const done = [];
		const ramps = await globe(shots, (g) => ({ tas: g.quantities.tas.ramp.stops, pr: g.quantities.pr.ramp.stops }));
		expect(ramps.pr.every((stop) => !ramps.tas.includes(stop)), 'the two ramps share a colour');
		for (const season of ['annual', 'jja']) {
			await choose(shots, 'pr', season);
			const views = await both(shots, [
				{ name: `pr ${season}, Africa and Europe`, center: [15, 30], zoom: 2.1, variable: 'pr' },
				{ name: `pr ${season}, Pacific`, center: [-150, -10], zoom: 2.1, variable: 'pr', along: meridian(180), minLandmarks: 100 }
			]);
			expect(views[0].gaps > 100, `${season}: ${views[0].gaps} pixels of dry cells in view of the Sahara`);
			done.push(...views.map((v) => `${v.text}, ${v.gaps} dry`), await verifyHatching('pr', season));
		}
		await choose(shots, 'tas', 'djf');
		done.push((await verifyView(shots, { name: 'tas djf, Africa and Europe', center: [15, 30], zoom: 2.1, rawCells: false })).text, await verifyHatching('tas', 'djf'));
		await choose(shots, 'tas', 'annual');
		return done.join('; ');
	});

	await check('map-context-loss', 'after the browser takes the WebGL context away and gives it back, the same picture returns', async () => {
		const p = await open('globe', { context: await newContext({ viewport: { width: 1280, height: 800 } }) });
		await settled(p);
		await p.evaluate(() => {
			globalThis.__lost = globalThis.__wdm.globe.view.map.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context');
			globalThis.__lost.loseContext();
		});
		await p.getByTestId('globe-status').filter({ hasText: 'took the graphics context away' }).waitFor();
		// Changed while there is nothing to draw on.
		await p.getByTestId('mode-level').check();
		await p.locator('[data-level="4"]').click();
		await p.evaluate(() => globalThis.__lost.restoreContext());
		await fieldReady(p);
		const layers = await globe(p, (g) => ({ order: g.view.map.getLayersOrder(), delta: g.view.layer.delta }));
		expect(layers.delta === 4 && layers.order.indexOf('field') === layers.order.indexOf('coastline') - 1, JSON.stringify(layers));
		const outlines = await globe(p, async (g) => JSON.stringify(await g.view.map.getSource('regions').getData()).length);
		expect(outlines > 10_000, 'the region outlines are gone');
		await bareGlobe(p);
		const view = await verifyView(p, { name: 'after restoring', center: [15, 30], zoom: 2.1, rawCells: false });
		await p.close();
		return view.text;
	});

	// ---- when something is missing ---------------------------------------------

	await check('map-basemap-tampered', 'a basemap file that does not match its checksum is refused and named; the field is drawn without it', async () => {
		const context = await newContext();
		await context.route('**/basemap/ne_110m_coastline.geojson', async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()) + ' ' });
		});
		const p = await open('globe', { context });
		const alert = p.getByRole('alert').filter({ hasText: 'coastlines' });
		await alert.waitFor({ timeout: 30_000 });
		expect(/does not match the checksum/.test(await alert.textContent()), await alert.textContent());
		await settled(p);
		await bareGlobe(p);
		return (await verifyView(p, { name: 'without coastlines', center: [15, 30], zoom: 2.1, rawCells: false })).text;
	});

	await check('map-basemap-stalled', 'basemap files that never arrive do not hold up the field', async () => {
		const context = await newContext();
		await context.route('**/basemap/*.geojson', () => {});
		const p = await open('globe', { context });
		await fieldReady(p);
		await p.waitForFunction(() => globalThis.__wdm?.globe?.view.layer?.uploads > 0, null, { timeout: 30_000 });
		await context.unrouteAll({ behavior: 'ignoreErrors' });
	});

	await check('map-basemap-after-leaving', 'the basemap arrives after leaving the page without writing to a removed map', async () => {
		const context = await newContext();
		let release;
		const held = new Promise((resolve) => (release = resolve));
		await context.route('**/basemap/*.geojson', async (route) => {
			await held;
			await route.continue();
		});
		const p = await open('globe', { context });
		const errors = [];
		p.on('pageerror', (err) => errors.push(err.message));
		try {
			await fieldReady(p);
			// Waiting for the responses alone would miss errors during checksum verification or delivery.
			const state = await p.evaluateHandle(() => {
				const { view } = globalThis.__wdm.globe;
				const result = { removed: false, delivered: false, returned: false, layerCleared: false };
				view.map.once('remove', () => (result.removed = true));
				const setBasemap = view.setBasemap.bind(view);
				view.setBasemap = (data) => {
					result.delivered = true;
					setBasemap(data);
					result.returned = true;
					result.layerCleared = view.layer === undefined;
				};
				return result;
			});
			await p.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'FaIR', exact: true }).click();
			await p.getByRole('heading', { level: 1, name: 'Warming under an emissions scenario' }).waitFor();
			await p.waitForFunction((s) => s.removed, state);
			expect(!(await state.jsonValue()).delivered, 'the basemap arrived before teardown');
			release();
			await p.waitForFunction((s) => s.delivered, state);
			const result = await state.jsonValue();
			expect(result.returned && !errors.length, errors.join('; ') || 'setBasemap threw after removal');
			expect(result.layerCleared, 'the removed map kept its field layer');
		} finally {
			release();
			await p.close();
		}
	});

	await check('map-first-view', 'the first view fetches the annual temperature and the longer manifest, and nothing of the other fields', async () => {
		const context = await newContext();
		const files = new Map();
		const pack = `${base}/packs/patterns/`;
		context.on('response', async (response) => {
			const { pathname } = new URL(response.url());
			if (pathname.startsWith(pack)) files.set(pathname.slice(pack.length), response);
		});
		const p = await open('globe', { context });
		await settled(p);
		const want = disk.manifest.files.filter((f) => f.file === 'regions.json' || f.file.startsWith('tas-patterns.zarr/')).map((f) => f.file);
		const got = [...files.keys()].filter((f) => f !== 'manifest.json');
		expect(got.every((f) => want.includes(f)), `also fetched: ${got.filter((f) => !want.includes(f))}`);
		const bytes = disk.manifest.files.filter((f) => got.includes(f.file)).reduce((sum, f) => sum + f.bytes, 0);
		const manifest = (await files.get('manifest.json').body()).length;
		await p.getByTestId('variable').selectOption('pr');
		await p.waitForLoadState('networkidle');
		await arrived(p, 'pr', 'annual');
		const added = [...files.keys()].filter((f) => f !== 'manifest.json' && !got.includes(f));
		expect(added.length > 0 && added.every((f) => f === 'regions-pr-annual.json' || f.startsWith('pr-annual-patterns.zarr/')), `for one more field: ${added}`);
		const more = disk.manifest.files.filter((f) => added.includes(f.file)).reduce((sum, f) => sum + f.bytes, 0);
		return `${got.length} files, ${bytes} bytes, and a manifest of ${manifest}; one precipitation field adds ${more}`;
	});

	await check('map-field-fails', 'a field that does not arrive is named, the page keeps the one it has with its labels, and choosing again tries again', async () => {
		const context = await newContext();
		await context.route('**/pr-djf-patterns.zarr/mean/**', (route) => route.fulfill({ status: 503, body: '' }));
		const p = await open('globe', { context });
		await settled(p);
		await p.getByTestId('variable').selectOption('pr');
		await arrived(p, 'pr', 'annual');
		await p.getByTestId('season').selectOption('djf');
		const alert = p.getByRole('alert').filter({ hasText: 'could not be loaded' });
		await alert.waitFor();
		expect(/precipitation, December–February.*503.*still shows precipitation, annual mean/.test(await alert.textContent()), await alert.textContent());
		expect((await p.getByTestId('season').inputValue()) === 'annual' && /precipitation, annual mean/.test(await p.getByTestId('legend').textContent()), 'controls and labels do not match the map');
		await context.unrouteAll();
		await choose(p, 'pr', 'djf');
		expect((await p.getByRole('alert').count()) === 0, 'the error stays');
	});

	await check('map-missing-chunk', 'a chunk the manifest does not list stops the page with its name, instead of drawing zeros', async () => {
		const context = await newContext();
		await context.route('**/packs/patterns/manifest.json', async (route) => {
			const manifest = await (await route.fetch()).json();
			manifest.files = manifest.files.filter((f) => !f.file.includes('tas-patterns.zarr/mean/c/'));
			await route.fulfill({ json: manifest });
		});
		const p = await open('globe', { context });
		const status = p.getByTestId('globe-status').filter({ hasText: 'Could not read the pattern pack' });
		await status.waitFor({ timeout: 30_000 });
		expect(/mean\/c\/0\/0 is missing from the manifest/.test(await status.textContent()), await status.textContent());
	});

	await check('map-no-webgl', 'without WebGL the page says why there is no globe, and the numbers still work', async () => {
		const context = await newContext();
		await context.addInitScript(() => {
			const original = HTMLCanvasElement.prototype.getContext;
			HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
				return /webgl/.test(kind) ? null : original.call(this, kind, ...rest);
			};
		});
		const p = await open('globe', { context });
		const status = p.getByTestId('globe-status').filter({ hasText: 'The globe cannot be drawn' });
		await status.waitFor({ timeout: 30_000 });
		await p.waitForFunction(() => globalThis.__wdm?.globe?.regions().length === 58, null, { timeout: 90_000 });
		await p.getByTestId('mode-level').check();
		await p.locator('[data-level="2"]').click();
		await readAt(p, 40, 15);
		near(await shown(p, 'probe-local'), 2 * disk.mean[cellOf(15, 40)], 5.01e-3, 'local warming');
		expect((await p.locator('[data-testid=region-table] tbody tr').count()) === 58, 'no table');
		return (await status.textContent()).trim();
	});

	await check('map-no-run', 'without a run the page draws, ranks and offers nothing, and says so; a fixed level still works', async () => {
		const context = await newContext();
		await context.route('**/*fair*.wasm', (route) => route.abort());
		const p = await open('globe', { context });
		const status = p.getByTestId('globe-status').filter({ hasText: 'No field is drawn: there is no run' });
		await status.waitFor({ timeout: 60_000 });
		await p.waitForFunction(() => globalThis.__wdm?.globe?.regions().length === 58, null, { timeout: 90_000 });
		expect((await p.getByTestId('region-table').count()) === 0 && (await p.getByTestId('csv').count()) === 0, 'a table or a download without numbers');
		await readAt(p, 40, 15);
		await p.locator('[data-testid=region][data-key=MED]').waitFor();
		expect(!/NaN/.test(await p.locator('main').innerText()), 'NaN on the page');
		// No number is not the same as too dry: that is a property of the pack, and temperature has no dry region.
		const beside = async (variable) => {
			await p.getByTestId('variable').selectOption(variable);
			await p.waitForFunction((v) => globalThis.__wdm?.globe?.shown().entry.variable === v, variable);
			const items = p.locator('[data-testid=region][data-key=MED] [data-testid=neighbours] li');
			await items.first().waitFor();
			const shownAs = await items.evaluateAll((all) => all.map((li) => [li.querySelector('button').dataset.key, li.querySelector('.num').textContent.trim()]));
			const { regions } = disk.field(variable, 'annual');
			const dry = shownAs.map(([key]) => key).filter((key) => Object.values(regions.find((r) => r.key === key).means).includes(null));
			for (const [key, text] of shownAs) expect(dry.includes(key) ? text === 'too dry' : /^–/.test(text), `${variable} without a run: ${key} beside MED reads "${text}"`);
			return `${dry.length} of ${shownAs.length}`;
		};
		const dry = { tas: await beside('tas'), pr: await beside('pr') };
		expect(/^0 of [1-9]/.test(dry.tas) && !/^0 /.test(dry.pr), `dry neighbours: ${dry.tas} for temperature, ${dry.pr} for precipitation`);
		await p.getByTestId('variable').selectOption('tas');
		await p.getByTestId('mode-level').check();
		await fieldReady(p);
		expect((await p.locator('[data-testid=region-table] tbody tr').count()) === 58 && (await p.getByTestId('csv').isEnabled()), 'no table at a fixed level');
		return `dry neighbours of MED: ${dry.tas} for temperature, ${dry.pr} for precipitation`;
	});

	await check('map-csv-waits', 'the download waits for the region names', async () => {
		const context = await newContext();
		let release;
		const held = new Promise((resolve) => (release = resolve));
		await context.route('**/bundles/atlas-native.rl', async (route) => {
			await held;
			await route.continue();
		});
		const p = await open('globe', { context });
		await p.getByTestId('csv').waitFor({ timeout: 90_000 });
		expect(await p.getByTestId('csv').isDisabled(), 'the file can be downloaded without names');
		release();
		await p.locator('[data-testid=csv]:enabled').waitFor({ timeout: 60_000 });
	});

	await check('map-after-stores', 'the map has its outlines when the Stores page opened the atlas first', async () => {
		const p = await open('stores', { context: await newContext() });
		await p.getByTestId('boot-status').filter({ hasText: 'Runtime ready.' }).waitFor({ timeout: 90_000 });
		await p.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Warming map' }).click();
		await settled(p);
		expect(new URL(p.url()).pathname === `${base}/globe`, p.url());
		expect((await p.getByRole('alert').count()) === 0, 'an error is shown');
	});
};
