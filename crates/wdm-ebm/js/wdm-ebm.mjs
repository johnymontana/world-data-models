// JavaScript wrapper around the C interface of the wdm-ebm WebAssembly module
// (see src/ffi.rs). Works in browsers, web workers and Node 22+. No build step
// and no dependencies. Types are in wdm-ebm.d.mts.
//
//   import { instantiate } from "./wdm-ebm.mjs";
//   const ebm = await instantiate(fetch("wdm_ebm.wasm"));
//   const now = ebm.equilibrium({ params: { co2: 560 }, start: "today" });
//   now.globalMean; now.temperature;      // °C, and °C by latitude band
//   ebm.sweep({ variable: "solarConstant", first: 1900, last: 1100, points: 81, start: "hot" }).tippings;
//   ebm.twoLayer({ forcing: new Float64Array(200).fill(3.9) }).surface;
//
// Results are copies: nothing has to be freed.

/** Interface version this wrapper was written for. */
export const ABI_VERSION = 1;

/** Names of the latitude model's parameters, in the order of `Params` in src/latitude.rs. */
export const PARAMETERS = Object.freeze([
  "solarConstant",
  "obliquity",
  "eccentricity",
  "emissionAtZero",
  "emissionSlope",
  "co2",
  "co2Reference",
  "albedoMean",
  "albedoGradient",
  "albedoIce",
  "freezing",
  "diffusivity",
  "waterDepth",
]);

/** The two-layer model's default parameters, as in src/two_layer.rs. */
export const TWO_LAYER_DEFAULTS = Object.freeze({ surfaceCapacity: 7.3, deepCapacity: 106, feedback: 1.13, exchange: 0.73, efficacy: 1 });

const CLIMATES = Object.freeze(["snowball", "ice-caps", "ice-free"]);
const STARTS = Object.freeze({ hot: 0, today: 1, snowball: 2 });
const VARIABLES = Object.freeze({ solarConstant: 0, co2: 1 });

/** Output selectors, as in src/ffi.rs. */
const Out = Object.freeze({
  latitude: 0,
  edges: 1,
  area: 2,
  insolation: 3,
  temperature: 4,
  albedo: 5,
  absorbed: 6,
  emitted: 7,
  transport: 8,
  summary: 9,
  years: 10,
  meanHistory: 11,
  iceLineHistory: 12,
  imbalanceHistory: 13,
  sweepValues: 14,
  sweepMean: 15,
  sweepIceLine: 16,
  tippings: 17,
  surface: 18,
  deep: 19,
  imbalance: 20,
  fast: 21,
  slow: 22,
  metrics: 23,
});

const decoder = new TextDecoder();

/**
 * Compile and instantiate the module.
 * @param source bytes, a compiled module, a Response, or a promise of one
 */
export async function instantiate(source) {
  source = await source;
  if (typeof Response !== "undefined" && source instanceof Response) source = await source.arrayBuffer();
  const result = await WebAssembly.instantiate(source, {});
  return new Ebm((result.instance ?? result).exports);
}

function lookup(table, name, what) {
  if (!Object.hasOwn(table, name)) throw new Error(`wdm-ebm: unknown ${what} ${JSON.stringify(name)}`);
  return table[name];
}

class Ebm {
  constructor(exports) {
    this.exports = exports;
    const version = exports.wdm_ebm_abi_version();
    if (version !== ABI_VERSION) throw new Error(`wdm-ebm: module has interface version ${version}, wrapper expects ${ABI_VERSION}`);
    const length = exports.wdm_ebm_params_len();
    if (length !== PARAMETERS.length) throw new Error(`wdm-ebm: module has ${length} parameters, wrapper knows ${PARAMETERS.length}`);
    const pointer = exports.wdm_ebm_alloc(length * 8);
    exports.wdm_ebm_default_params(pointer);
    const values = new Float64Array(exports.memory.buffer, pointer, length);
    /** Default parameters of the latitude model. */
    this.defaults = Object.freeze(Object.fromEntries(PARAMETERS.map((name, i) => [name, values[i]])));
    exports.wdm_ebm_free(pointer, length * 8);
  }

  /** Call `fn(pointer, length)` for each array in `inputs`, then read and free the output it returns. */
  _run(inputs, fn, read) {
    const x = this.exports;
    const buffers = inputs.map((values) => {
      const pointer = x.wdm_ebm_alloc(values.length * 8);
      if (values.length > 0 && !pointer) throw new Error("wdm-ebm: out of memory");
      if (values.length > 0) new Float64Array(x.memory.buffer, pointer, values.length).set(values);
      return [pointer, values.length];
    });
    const handle = fn(...buffers);
    for (const [pointer, length] of buffers) x.wdm_ebm_free(pointer, length * 8);
    if (!handle) {
      const bytes = new Uint8Array(x.memory.buffer, x.wdm_ebm_last_error_ptr(), x.wdm_ebm_last_error_len());
      throw new Error(`wdm-ebm: ${decoder.decode(bytes)}`);
    }
    try {
      return read((which) => new Float64Array(x.memory.buffer, x.wdm_ebm_output_ptr(handle, which), x.wdm_ebm_output_len(handle, which)).slice());
    } finally {
      x.wdm_ebm_output_free(handle);
    }
  }

  _params(params = {}) {
    for (const name of Object.keys(params)) if (!PARAMETERS.includes(name)) throw new Error(`wdm-ebm: unknown parameter ${JSON.stringify(name)}`);
    return PARAMETERS.map((name) => params[name] ?? this.defaults[name]);
  }

  /** The climate the model settles in from a start. */
  equilibrium({ params, bands = 180, start = "today" } = {}) {
    const [kind, given] = startOf(start);
    return this._run([this._params(params), given], ([p, pl], [g, gl]) => this.exports.wdm_ebm_equilibrium(p, pl, bands, kind, g, gl), readState);
  }

  /** The climate over time, from a start, in `steps` steps of `stepYears`. */
  transient({ params, bands = 180, start = "today", stepYears = 0.05, steps = 400 } = {}) {
    const [kind, given] = startOf(start);
    return this._run(
      [this._params(params), given],
      ([p, pl], [g, gl]) => this.exports.wdm_ebm_transient(p, pl, bands, kind, g, gl, stepYears, steps),
      (out) => ({
        ...readState(out),
        history: { years: out(Out.years), globalMean: out(Out.meanHistory), iceLine: out(Out.iceLineHistory), imbalance: out(Out.imbalanceHistory) },
      }),
    );
  }

  /** Equilibria as one parameter changes slowly from `first` to `last` and back. */
  sweep({ params, bands = 180, start = "hot", variable = "solarConstant", first, last, points = 81 }) {
    const which = lookup(VARIABLES, variable, "sweep variable");
    const kind = lookup(STARTS, start, "start");
    return this._run(
      [this._params(params)],
      ([p, pl]) => this.exports.wdm_ebm_sweep(p, pl, bands, kind, which, first, last, points),
      (out) => {
        const values = out(Out.sweepValues);
        const mean = out(Out.sweepMean);
        const iceLine = out(Out.sweepIceLine);
        const leg = (from, to) => ({ globalMean: mean.slice(from, to), iceLine: iceLine.slice(from, to) });
        const t = out(Out.tippings);
        const tippings = Array.from({ length: t.length / 8 }, (_, i) => {
          const [back, at, from, to, meanBefore, meanAfter, iceLineBefore, iceLineAfter] = t.subarray(i * 8, i * 8 + 8);
          return { leg: back === 0 ? "out" : "back", at, from: CLIMATES[from], to: CLIMATES[to], meanBefore, meanAfter, iceLineBefore, iceLineAfter };
        });
        return { variable, values, out: leg(0, values.length), back: leg(values.length, 2 * values.length), tippings };
      },
    );
  }

  /** The two-layer model from rest. `forcing[i]` applies at `i * stepYears`, joined by straight lines. */
  twoLayer({ params = {}, forcing, stepYears = 1, doublingForcing = 3.93 }) {
    for (const name of Object.keys(params)) if (!Object.hasOwn(TWO_LAYER_DEFAULTS, name)) throw new Error(`wdm-ebm: unknown parameter ${JSON.stringify(name)}`);
    const p = { ...TWO_LAYER_DEFAULTS, ...params };
    return this._run(
      [forcing],
      ([f, fl]) => this.exports.wdm_ebm_two_layer(p.surfaceCapacity, p.deepCapacity, p.feedback, p.exchange, p.efficacy, doublingForcing, f, fl, stepYears),
      (out) => {
        const [ecs, tcr, fastTime, slowTime, fastShare, slowShare] = out(Out.metrics);
        return {
          surface: out(Out.surface),
          deep: out(Out.deep),
          imbalance: out(Out.imbalance),
          fast: out(Out.fast),
          slow: out(Out.slow),
          ecs,
          tcr,
          fastTime,
          slowTime,
          fastShare,
          slowShare,
        };
      },
    );
  }
}

const startOf = (start) => (typeof start === "string" ? [lookup(STARTS, start, "start"), []] : [3, start]);

function readState(out) {
  const [climate, globalMean, iceLineNorth, iceLineSouth, iceArea, insolation, absorbed, emitted, iterations] = out(Out.summary);
  return {
    climate: CLIMATES[climate],
    globalMean,
    iceLineNorth,
    iceLineSouth,
    iceArea,
    iterations,
    budget: { insolation, absorbed, reflected: insolation - absorbed, emitted, imbalance: absorbed - emitted },
    latitude: out(Out.latitude),
    edges: out(Out.edges),
    area: out(Out.area),
    insolation: out(Out.insolation),
    temperature: out(Out.temperature),
    albedo: out(Out.albedo),
    absorbed: out(Out.absorbed),
    emitted: out(Out.emitted),
    transport: out(Out.transport),
  };
}
