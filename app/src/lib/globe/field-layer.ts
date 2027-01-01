// A scalar field on the globe, scaled and coloured in the fragment shader.
//
// The field is one RG32F texture, one texel per grid cell: the pattern, and a
// flag for cells to hatch. Each frame the shader computes
// `value = delta * pattern` and looks the colour up in a ramp texture, so
// changing `delta` costs one uniform and no CPU work or upload.
//
// How it stays correct on a sphere:
// - Geometry is a lattice of longitude/latitude points projected by MapLibre's
//   own shader prelude (`projectToSphere`), so it follows the map through globe,
//   the globe to mercator transition and flat mercator. A row that reaches a
//   pole uses MapLibre's pole vertices, since mercator has no coordinate for
//   90 degrees.
// - The lattice covers the part of the world in view, not always all of it, so
//   its flat facets shrink as the map zooms in. A 2 degree mesh sits up
//   to 0.03% of the globe's radius inside the sphere, which at zoom 5.5 shifted
//   the field by a device pixel against the map's own unprojection.
// - Each vertex also carries its direction on the unit sphere. The fragment
//   shader turns the interpolated direction back into longitude and latitude,
//   so the lookup is per pixel and has no seam: nothing is interpolated across
//   the antimeridian, and longitude simply wraps in the grid.
// - Sampling is done by hand with `texelFetch`: nearest for the raw cells, or
//   bilinear between cell centres with wrap in longitude, clamp at the poles
//   and missing cells left out of the blend. That needs no float-filtering
//   extension and cannot bleed a missing value into its neighbours.
// - Cell edges were measured within one device pixel of `map.project` from
//   zoom 5 to 11. Above that MapLibre turns flat, and the field drifts from
//   the map. MAX_ZOOM keeps clear of that.
//
// Hatching is drawn in screen space, whole cells at a time, so its lines keep
// their width and spacing at every zoom.
//
// After a lost WebGL context MapLibre drops custom layers and every handle
// here is dead: make a new FieldLayer, do not add the old one again.
//
// All GL work happens inside `render`, where MapLibre has reset the state a
// custom layer may assume and restores its own afterwards.

import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';
import type { LonLatGrid } from './grid';
import { rampTexels, type Ramp } from './ramp';

/** The closest zoom a map with this layer may offer; a 1.25 degree cell is then 450 pixels wide. */
export const MAX_ZOOM = 8;

export interface FieldLayerOptions {
	id: string;
	grid: LonLatGrid;
	/** Row-major, `nlat` rows of `nlon` values; NaN marks a missing cell. */
	data: Float32Array;
	ramp: Ramp;
	/** One byte per cell, as `data`: 1 to hatch the cell. */
	hatched?: Uint8Array;
}

/**
 * Lattice cells east-west and north-south: 1 degree facets when the whole world is in view. As many as 16-bit indices
 * allow. Facets of 2 degrees shifted the field near the limb by about 0.1 pixel, which showed where precipitation changes steeply.
 */
const LATTICE = { columns: 360, rows: 180 };
const WHOLE_WORLD: Window = [-180, -90, 360, 180];
/** MapLibre's world is 512 pixels wide at zoom 0. */
const TILE_SIZE = 512;
/** The latitude at which the mercator square ends. */
const MERCATOR_END = 85.051129;
/** What a missing cell holds in the texture: NaN is not portable through GLSL. */
const MISSING = 1e30;
const RAMP_SIZE = 256;
/** Distance between hatch lines along the screen's axes, in CSS pixels. */
const HATCH_SPACING = 9;

/** West and south edges, then east-west and north-south extent, in degrees. */
type Window = [number, number, number, number];

// MapLibre's prelude reads a second position of y = -32768 as "this vertex is the north pole" and 32767 as the south.
const vertexSource = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
uniform vec4 u_window;
in vec2 a_lattice;
out vec3 v_direction;
void main() {
	float lon = radians(u_window.x + a_lattice.x * u_window.z);
	float lat = radians(clamp(u_window.y + a_lattice.y * u_window.w, -90.0, 90.0));
	float pole = abs(lat) < radians(89.9999) ? 0.0 : (lat > 0.0 ? -32768.0 : 32767.0);
	// Web mercator, with x and y in 0..1. A pole has no y; MapLibre places it from the marker.
	vec2 position = vec2(lon / (2.0 * PI) + 0.5, pole == 0.0 ? 0.5 - log(tan(PI / 4.0 + lat / 2.0)) / (2.0 * PI) : 0.5);
#ifdef GLOBE
	// The direction is where MapLibre's own code puts this vertex, not one worked out separately from lon and lat:
	// log, tan and exp are approximate on a GPU, and the two were up to 8 pixels apart at zoom 11. Scaling it to
	// length 1 matters too, since approximate sines leave the vertex up to 3 pixels' worth inside the sphere.
	v_direction = projectToSphere(position, vec2(0.0, pole));
	v_direction /= sqrt(dot(v_direction, v_direction));
	gl_Position = interpolateProjection(vec2(position.x, pole == 0.0 ? position.y : pole), v_direction - globeTileOrigin(), 0.0);
#else
	// A flat map ends at the mercator square: fold the polar rows onto its edge.
	position.y = clamp(position.y, 0.0, 1.0);
	v_direction = vec3(sin(lon) * cos(lat), sin(lat), cos(lon) * cos(lat));
	gl_Position = projectTile(position, vec2(0.0, pole));
#endif
}`;

const fragmentSource = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_field;
uniform sampler2D u_ramp;
uniform ivec2 u_size;      // columns, rows
uniform vec4 u_grid;       // lon0, dlon, lat0, dlat, in degrees
uniform vec2 u_domain;     // values at the two ends of the ramp
uniform float u_delta;
uniform float u_opacity;
uniform bool u_nearest;
uniform float u_hatch;     // distance between hatch lines in device pixels; 0 for none
in vec3 v_direction;
out vec4 fragColor;

const float MISSING = ${MISSING.toExponential(1)};

// Longitude wraps; latitude clamps, which fills the caps poleward of the last row's centre.
vec2 texel(ivec2 at) {
	int i = at.x - u_size.x * int(floor(float(at.x) / float(u_size.x)));
	return texelFetch(u_field, ivec2(i, clamp(at.y, 0, u_size.y - 1)), 0).rg;
}
float cell(ivec2 at) { return texel(at).r; }

void main() {
	vec3 d = normalize(v_direction);
	float lon = degrees(atan(d.x, d.z));
	float lat = degrees(asin(clamp(d.y, -1.0, 1.0)));
	// Cell units: integers are cell centres.
	vec2 at = vec2((lon - u_grid.x) / u_grid.y, (lat - u_grid.z) / u_grid.w);

	float pattern;
	if (u_nearest) {
		pattern = cell(ivec2(floor(at + 0.5)));
		if (pattern > 0.5 * MISSING) discard;
	} else {
		ivec2 base = ivec2(floor(at));
		vec2 f = at - floor(at);
		vec4 values = vec4(cell(base), cell(base + ivec2(1, 0)), cell(base + ivec2(0, 1)), cell(base + ivec2(1, 1)));
		vec4 weights = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
		vec4 present = vec4(lessThan(values, vec4(0.5 * MISSING)));
		// A pixel inside a missing cell is not drawn, so coverage follows cell edges.
		if (present[(f.x < 0.5 ? 0 : 1) + (f.y < 0.5 ? 0 : 2)] == 0.0) discard;
		// Leave missing neighbours out and rescale, so a gap never drags a value towards it.
		pattern = dot(values * present, weights) / dot(weights, present);
	}

	float t = clamp((u_delta * pattern - u_domain.x) / (u_domain.y - u_domain.x), 0.0, 1.0);
	// Texel centres span the ramp end to end.
	vec3 colour = texture(u_ramp, vec2((t * ${(RAMP_SIZE - 1).toFixed(1)} + 0.5) / ${RAMP_SIZE.toFixed(1)}, 0.5)).rgb;
	if (u_hatch > 0.0 && texel(ivec2(floor(at + 0.5))).g > 0.5) {
		// A dark line with a light edge, so that it shows on every colour of the ramp.
		float across = mod(gl_FragCoord.x + gl_FragCoord.y, u_hatch) / u_hatch;
		colour = across < 0.2 ? vec3(0.08) : across < 0.32 ? mix(colour, vec3(1.0), 0.6) : colour;
	}
	// MapLibre blends premultiplied colour.
	fragColor = vec4(colour * u_opacity, u_opacity);
}`;

interface Program {
	program: WebGLProgram;
	uniform: (name: string) => WebGLUniformLocation | null;
}

/** A regular lattice over the unit square, which the vertex shader stretches over the window. */
function buildLattice(): { vertices: Float32Array; indices: Uint16Array } {
	const { columns, rows } = LATTICE;
	const vertices = new Float32Array((columns + 1) * (rows + 1) * 2);
	for (let r = 0; r <= rows; r += 1) {
		for (let c = 0; c <= columns; c += 1) vertices.set([c / columns, r / rows], (r * (columns + 1) + c) * 2);
	}
	const indices = new Uint16Array(columns * rows * 6);
	for (let r = 0; r < rows; r += 1) {
		for (let c = 0; c < columns; c += 1) {
			const a = r * (columns + 1) + c;
			const b = a + columns + 1;
			indices.set([a, a + 1, b, a + 1, b + 1, b], (r * columns + c) * 6);
		}
	}
	return { vertices, indices };
}

/**
 * A longitude/latitude window that contains everything the camera can see of the globe: a cap around the map's
 * centre, sized from the zoom when looking straight down and from the horizon when pitched.
 */
function visibleWindow(map: MapLibreMap): Window {
	const radians = Math.PI / 180;
	const centre = map.getCenter();
	const canvas = map.getCanvas();
	const phi = centre.lat * radians;
	// The globe is drawn at mercator's scale for the centre's latitude, and past the end of mercator at the scale there.
	const scaleAt = Math.min(Math.abs(centre.lat), MERCATOR_END) * radians;
	const radius = (TILE_SIZE * 2 ** map.getZoom()) / (2 * Math.PI * Math.cos(scaleAt));
	const distance = canvas.clientHeight / 2 / Math.tan((map.getVerticalFieldOfView() * radians) / 2);
	const pitch = map.getPitch() * radians;
	// The camera, in a plane through the globe's centre with the map's centre straight up.
	const across = distance * Math.sin(pitch);
	const up = radius + distance * Math.cos(pitch);
	const horizon = Math.acos(Math.min(1, radius / Math.hypot(across, up))) + Math.atan2(across, up);
	let cap = horizon;
	if (pitch < 0.01) {
		// Looking straight down, the corner of the screen farthest from the centre bounds the cap more tightly.
		const at = map.project(centre);
		const reach = Math.max(...[0, canvas.clientWidth].flatMap((x) => [0, canvas.clientHeight].map((y) => Math.hypot(x - at.x, y - at.y))));
		const ray = Math.atan(reach / distance);
		const sine = ((radius + distance) / radius) * Math.sin(ray);
		if (sine < 1) cap = Math.min(cap, Math.asin(sine) - ray);
	}
	cap *= 1.15;
	if (cap > 1.2) return WHOLE_WORLD;
	const south = Math.max(-90, centre.lat - cap / radians);
	const north = Math.min(90, centre.lat + cap / radians);
	// A cap that reaches a pole spans every longitude.
	if (south === -90 || north === 90) return [-180, south, 360, north - south];
	const half = Math.asin(Math.min(1, Math.sin(cap) / Math.cos(phi))) / radians;
	return [centre.lng - half, south, 2 * half, north - south];
}

export class FieldLayer implements CustomLayerInterface {
	readonly id: string;
	readonly type = 'custom' as const;
	readonly renderingMode = '2d' as const;

	/** Global-mean warming the pattern is scaled by. Nothing is drawn while it is NaN. */
	delta = NaN;
	/** Draw the raw grid cells instead of interpolating between their centres. */
	nearest = false;
	/** Draw the hatching over flagged cells. */
	hatching = false;
	opacity = 1;
	/** Time spent in the last texture upload, for the measurement harness. */
	lastUploadMs = 0;
	uploads = 0;

	private readonly grid: LonLatGrid;
	private ramp: Ramp;
	private data: Float32Array;
	private hatched: Uint8Array | undefined;
	private dataDirty = true;
	private rampDirty = true;
	private map: MapLibreMap | undefined;
	private readonly programs = new Map<string, Program>();
	private vao: WebGLVertexArrayObject | null = null;
	private buffers: WebGLBuffer[] = [];
	private indexCount = 0;
	private fieldTexture: WebGLTexture | null = null;
	private rampTexture: WebGLTexture | null = null;
	private readonly matrix = new Float32Array(16);
	private readonly fallbackMatrix = new Float32Array(16);

	constructor(options: FieldLayerOptions) {
		this.id = options.id;
		this.grid = options.grid;
		this.data = options.data;
		this.ramp = options.ramp;
		this.hatched = options.hatched;
	}

	onAdd(map: MapLibreMap): void {
		this.map = map;
	}

	onRemove(_map: MapLibreMap, gl: WebGL2RenderingContext): void {
		for (const { program } of this.programs.values()) gl.deleteProgram(program);
		this.programs.clear();
		for (const buffer of this.buffers) gl.deleteBuffer(buffer);
		gl.deleteVertexArray(this.vao);
		gl.deleteTexture(this.fieldTexture);
		gl.deleteTexture(this.rampTexture);
		this.buffers = [];
		this.vao = this.fieldTexture = this.rampTexture = null;
		this.dataDirty = this.rampDirty = true;
		this.map = undefined;
	}

	setDelta(delta: number): void {
		this.delta = delta;
		this.map?.triggerRepaint();
	}

	setNearest(nearest: boolean): void {
		this.nearest = nearest;
		this.map?.triggerRepaint();
	}

	setHatching(hatching: boolean): void {
		this.hatching = hatching;
		this.map?.triggerRepaint();
	}

	setRamp(ramp: Ramp): void {
		if (ramp === this.ramp) return;
		this.ramp = ramp;
		this.rampDirty = true;
		this.map?.triggerRepaint();
	}

	/** Replace the field's values, and the cells to hatch (same grid). The texture is uploaded with the next frame. */
	setData(data: Float32Array, hatched?: Uint8Array): void {
		if (data.length !== this.data.length) throw new Error('setData: the grid cannot change');
		this.data = data;
		this.hatched = hatched;
		this.dataDirty = true;
		this.map?.triggerRepaint();
	}

	render(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
		if (Number.isNaN(this.delta)) return;
		const { program, uniform } = this.program(gl, input.shaderData);
		if (!this.vao) this.createMesh(gl);
		if (this.rampDirty) this.uploadRamp(gl);
		if (this.dataDirty) this.uploadField(gl);

		gl.useProgram(program);

		// MapLibre's projection uniforms; the flat-map prelude declares only the first.
		const projection = input.defaultProjectionData;
		this.matrix.set(projection.mainMatrix);
		this.fallbackMatrix.set(projection.fallbackMatrix);
		gl.uniformMatrix4fv(uniform('u_projection_matrix'), false, this.matrix);
		gl.uniformMatrix4fv(uniform('u_projection_fallback_matrix'), false, this.fallbackMatrix);
		gl.uniform4fv(uniform('u_projection_tile_mercator_coords'), projection.tileMercatorCoords);
		gl.uniform4fv(uniform('u_projection_clipping_plane'), projection.clippingPlane);
		gl.uniform4fv(uniform('u_projection_tile_origin'), projection.tileOrigin);
		gl.uniform2fv(uniform('u_projection_tile_origin_position'), projection.tileOriginPosition);
		gl.uniform1f(uniform('u_projection_transition'), projection.projectionTransition);

		gl.uniform4fv(uniform('u_window'), this.map ? visibleWindow(this.map) : WHOLE_WORLD);
		const { grid } = this;
		gl.uniform2i(uniform('u_size'), grid.nlon, grid.nlat);
		gl.uniform4f(uniform('u_grid'), grid.lon0, grid.dlon, grid.lat0, grid.dlat);
		gl.uniform2f(uniform('u_domain'), this.ramp.domain[0], this.ramp.domain[1]);
		gl.uniform1f(uniform('u_delta'), this.delta);
		gl.uniform1f(uniform('u_opacity'), this.opacity);
		gl.uniform1i(uniform('u_nearest'), this.nearest ? 1 : 0);
		gl.uniform1f(uniform('u_hatch'), this.hatching ? HATCH_SPACING * devicePixelRatio : 0);

		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.fieldTexture);
		gl.uniform1i(uniform('u_field'), 0);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.rampTexture);
		gl.uniform1i(uniform('u_ramp'), 1);

		gl.bindVertexArray(this.vao);
		gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
		gl.bindVertexArray(null);
	}

	/** One program per projection variant: MapLibre's prelude differs between globe and flat maps. */
	private program(gl: WebGL2RenderingContext, shaderData: CustomRenderMethodInput['shaderData']): Program {
		const cached = this.programs.get(shaderData.variantName);
		if (cached) return cached;
		const compile = (type: number, source: string) => {
			const shader = gl.createShader(type)!;
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`field layer shader: ${gl.getShaderInfoLog(shader)}`);
			return shader;
		};
		const program = gl.createProgram()!;
		gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource(shaderData.vertexShaderPrelude, shaderData.define)));
		gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
		// A fixed attribute slot, so one vertex array serves every variant.
		gl.bindAttribLocation(program, 0, 'a_lattice');
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`field layer program: ${gl.getProgramInfoLog(program)}`);
		const locations = new Map<string, WebGLUniformLocation | null>();
		const entry: Program = {
			program,
			uniform: (name) => {
				if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
				return locations.get(name) ?? null;
			}
		};
		this.programs.set(shaderData.variantName, entry);
		return entry;
	}

	private createMesh(gl: WebGL2RenderingContext): void {
		const lattice = buildLattice();
		this.vao = gl.createVertexArray();
		gl.bindVertexArray(this.vao);
		const vertexBuffer = gl.createBuffer()!;
		gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
		gl.bufferData(gl.ARRAY_BUFFER, lattice.vertices, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		const indexBuffer = gl.createBuffer()!;
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lattice.indices, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		this.buffers = [vertexBuffer, indexBuffer];
		this.indexCount = lattice.indices.length;
	}

	private uploadRamp(gl: WebGL2RenderingContext): void {
		this.rampTexture ??= gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.rampTexture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, RAMP_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rampTexels(this.ramp.stops, RAMP_SIZE));
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		this.rampDirty = false;
	}

	private uploadField(gl: WebGL2RenderingContext): void {
		const start = performance.now();
		const { nlon, nlat } = this.grid;
		const texels = new Float32Array(2 * this.data.length);
		this.data.forEach((value, k) => {
			texels[2 * k] = Number.isNaN(value) ? MISSING : value;
			texels[2 * k + 1] = this.hatched?.[k] ?? 0;
		});
		const first = !this.fieldTexture;
		if (first) this.fieldTexture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.fieldTexture);
		if (first) {
			// RG32F is core WebGL2 as long as it is not filtered, and the shader samples by hand.
			gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, nlon, nlat);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		}
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nlon, nlat, gl.RG, gl.FLOAT, texels);
		this.dataDirty = false;
		this.uploads += 1;
		this.lastUploadMs = performance.now() - start;
	}
}
