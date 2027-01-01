// Types for wdm-ebm.mjs. Equations and sources are in the crate's rustdoc.

type Numbers = Float64Array<ArrayBuffer>;

export declare const ABI_VERSION: 1;
export declare const PARAMETERS: readonly (keyof LatitudeParams)[];
export declare const TWO_LAYER_DEFAULTS: Readonly<TwoLayerParams>;

/** What decides the latitude model's climate. Angles in degrees. */
export interface LatitudeParams {
  /** S₀, W m⁻². */
  solarConstant: number;
  obliquity: number;
  eccentricity: number;
  /** A, W m⁻²: emission at 0 °C with CO₂ at its reference. */
  emissionAtZero: number;
  /** B, W m⁻² K⁻¹. */
  emissionSlope: number;
  /** ppm */
  co2: number;
  /** ppm at which `emissionAtZero` holds. */
  co2Reference: number;
  /** a₀ */
  albedoMean: number;
  /** a₂ */
  albedoGradient: number;
  /** αᵢ */
  albedoIce: number;
  /** T_f, °C. */
  freezing: number;
  /** D, W m⁻² K⁻¹. */
  diffusivity: number;
  /** m */
  waterDepth: number;
}

export type StartName = "hot" | "today" | "snowball";
/** A named start, or a temperature (°C) for every band from south to north. */
export type Start = StartName | ArrayLike<number>;
export type Climate = "snowball" | "ice-caps" | "ice-free";

export interface LatitudeRequest {
  /** Anything left out takes its default. */
  params?: Partial<LatitudeParams>;
  /** Even, 10 to 2000. Default 180. */
  bands?: number;
  /** Default `today`. */
  start?: Start;
}

/** A climate. Arrays run from south to north. */
export interface LatitudeState {
  climate: Climate;
  /** °C */
  globalMean: number;
  /** Degrees: 90 without ice, 0 for a snowball. */
  iceLineNorth: number;
  /** Degrees: −90 without ice, 0 for a snowball. */
  iceLineSouth: number;
  /** Share of the globe under ice, 0 to 1. */
  iceArea: number;
  iterations: number;
  /** Global means, W m⁻². */
  budget: { insolation: number; absorbed: number; reflected: number; emitted: number; imbalance: number };
  /** Band centres, degrees. */
  latitude: Numbers;
  /** Band edges, degrees; one more than there are bands. */
  edges: Numbers;
  /** Share of the globe's area in each band. */
  area: Numbers;
  /** W m⁻² */
  insolation: Numbers;
  /** °C */
  temperature: Numbers;
  albedo: Numbers;
  /** W m⁻² */
  absorbed: Numbers;
  /** W m⁻² */
  emitted: Numbers;
  /** Northward heat transport at `edges`, PW. */
  transport: Numbers;
}

export interface TransientRequest extends LatitudeRequest {
  /** Default 0.05. */
  stepYears?: number;
  /** Default 400. */
  steps?: number;
}

export interface TransientRun extends LatitudeState {
  /** Global values at the start and after every step. */
  history: { years: Numbers; globalMean: Numbers; iceLine: Numbers; imbalance: Numbers };
}

export type SweepVariable = "solarConstant" | "co2";

export interface SweepRequest extends Omit<LatitudeRequest, "start"> {
  /** Default `hot`. */
  start?: StartName;
  /** Default `solarConstant`, in equal steps; `co2` goes in equal ratios. */
  variable?: SweepVariable;
  first: number;
  last: number;
  /** 2 to 2000. Default 81. */
  points?: number;
}

export interface SweepLeg {
  /** °C, aligned with `SweepRun.values`. */
  globalMean: Numbers;
  /** Degrees, aligned with `SweepRun.values`. */
  iceLine: Numbers;
}

export interface Tipping {
  leg: "out" | "back";
  /** Value of the swept parameter at which the climate changes kind. */
  at: number;
  from: Climate;
  to: Climate;
  meanBefore: number;
  meanAfter: number;
  iceLineBefore: number;
  iceLineAfter: number;
}

export interface SweepRun {
  variable: SweepVariable;
  /** From `first` to `last`. Both legs are in this order. */
  values: Numbers;
  out: SweepLeg;
  back: SweepLeg;
  /** In the order met: the way out, then the way back. */
  tippings: Tipping[];
}

/** Heat capacities in W yr m⁻² K⁻¹; feedback and exchange in W m⁻² K⁻¹. */
export interface TwoLayerParams {
  /** C */
  surfaceCapacity: number;
  /** C₀ */
  deepCapacity: number;
  /** λ */
  feedback: number;
  /** γ */
  exchange: number;
  /** ε; 1 leaves it out. */
  efficacy: number;
}

export interface TwoLayerRequest {
  params?: Partial<TwoLayerParams>;
  /** W m⁻² at `i * stepYears`. */
  forcing: ArrayLike<number>;
  /** Default 1. */
  stepYears?: number;
  /** Forcing of a doubling of CO₂, for `ecs` and `tcr`. Default 3.93 W m⁻² (IPCC AR6); the CMIP5 models behind the default parameters had 3.45. */
  doublingForcing?: number;
}

export interface TwoLayerRun {
  /** K */
  surface: Numbers;
  /** K */
  deep: Numbers;
  /** W m⁻² */
  imbalance: Numbers;
  /** The part of `surface` that follows within years, K. */
  fast: Numbers;
  /** The part that follows over centuries, K; `fast + slow = surface`. */
  slow: Numbers;
  /** Equilibrium climate sensitivity, K. */
  ecs: number;
  /** Transient climate response, K. */
  tcr: number;
  /** Years. */
  fastTime: number;
  /** Years. */
  slowTime: number;
  fastShare: number;
  slowShare: number;
}

export declare class Ebm {
  private constructor();
  readonly defaults: Readonly<LatitudeParams>;
  equilibrium(request?: LatitudeRequest): LatitudeState;
  transient(request?: TransientRequest): TransientRun;
  sweep(request: SweepRequest): SweepRun;
  twoLayer(request: TwoLayerRequest): TwoLayerRun;
}

export declare function instantiate(source: BufferSource | WebAssembly.Module | Response | Promise<BufferSource | WebAssembly.Module | Response>): Promise<Ebm>;
