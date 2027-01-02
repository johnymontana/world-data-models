//! A C interface, for WebAssembly and other hosts, in the manner of
//! `wdm-fair`: no binding generator, objects as opaque pointers, arrays as
//! pointer and length. `js/wdm-ebm.mjs` wraps it for JavaScript.
//!
//! # Conventions
//!
//! * To pass numbers in, get a buffer with [`wdm_ebm_alloc`], write to it,
//!   call the function, then release it with [`wdm_ebm_free`]. Inputs are
//!   copied during the call.
//! * The functions that run a model return an [`Output`], or null on failure;
//!   the message is then available from [`wdm_ebm_last_error_ptr`] and
//!   [`wdm_ebm_last_error_len`] until the next failing call.
//! * An output holds arrays by selector (the `OUT_` constants), valid until
//!   [`wdm_ebm_output_free`]. In WebAssembly, re-create typed-array views
//!   after any call that may allocate.
//! * Not safe to call from several threads on the same objects.

use std::sync::Mutex;

use crate::{LatitudeModel, Params, Start, State, SweepVariable, TwoLayer};

/// Version of this interface; changes when a function's meaning changes.
pub const ABI_VERSION: u32 = 1;

/// Centres of the latitude bands, degrees.
pub const OUT_LATITUDE: u32 = 0;
/// Edges of the bands, degrees.
pub const OUT_EDGES: u32 = 1;
/// Share of the globe's area in each band.
pub const OUT_AREA: u32 = 2;
/// Sunlight by band, W m⁻².
pub const OUT_INSOLATION: u32 = 3;
/// Temperature by band, °C.
pub const OUT_TEMPERATURE: u32 = 4;
/// Albedo by band.
pub const OUT_ALBEDO: u32 = 5;
/// Absorbed sunlight by band, W m⁻².
pub const OUT_ABSORBED: u32 = 6;
/// Emitted longwave radiation by band, W m⁻².
pub const OUT_EMITTED: u32 = 7;
/// Northward heat transport at the edges, PW.
pub const OUT_TRANSPORT: u32 = 8;
/// Nine numbers about a state: climate (0 snowball, 1 ice caps, 2 ice-free),
/// global mean temperature, northern and southern ice edge, ice-covered share,
/// global means of sunlight, absorbed and emitted, and the iterations taken.
pub const OUT_SUMMARY: u32 = 9;
/// Years since the start of a run in time.
pub const OUT_YEARS: u32 = 10;
/// Global mean temperature over time, °C.
pub const OUT_MEAN_HISTORY: u32 = 11;
/// Northern ice edge over time, degrees.
pub const OUT_ICE_LINE_HISTORY: u32 = 12;
/// Top-of-atmosphere imbalance over time, W m⁻².
pub const OUT_IMBALANCE_HISTORY: u32 = 13;
/// Values of the swept parameter.
pub const OUT_SWEEP_VALUES: u32 = 14;
/// Global mean temperature on the way out, then on the way back, °C.
pub const OUT_SWEEP_MEAN: u32 = 15;
/// Northern ice edge on the way out, then on the way back, degrees.
pub const OUT_SWEEP_ICE_LINE: u32 = 16;
/// Eight numbers per tipping point: leg, parameter value, climate before and
/// after, global mean before and after, ice edge before and after.
pub const OUT_TIPPINGS: u32 = 17;
/// Surface temperature change of the two-layer model, K.
pub const OUT_SURFACE: u32 = 18;
/// Deep-ocean temperature change, K.
pub const OUT_DEEP: u32 = 19;
/// Top-of-atmosphere imbalance of the two-layer model, W m⁻².
pub const OUT_IMBALANCE: u32 = 20;
/// The fast part of the surface temperature change, K.
pub const OUT_FAST: u32 = 21;
/// The slow part of the surface temperature change, K.
pub const OUT_SLOW: u32 = 22;
/// Six numbers: ECS and TCR (K), fast and slow time scale (years), fast and
/// slow share of the response to a step.
pub const OUT_METRICS: u32 = 23;
const OUT_COUNT: usize = 24;

static LAST_ERROR: Mutex<String> = Mutex::new(String::new());

/// Arrays by selector.
pub struct Output(Vec<Vec<f64>>);

impl Output {
    fn new() -> Self {
        Output(vec![Vec::new(); OUT_COUNT])
    }

    fn set(&mut self, which: u32, values: Vec<f64>) {
        self.0[which as usize] = values;
    }

    fn set_state(&mut self, model: &LatitudeModel, state: State) {
        let sunlight = model.insolation();
        self.set(
            OUT_SUMMARY,
            vec![
                state.climate() as u32 as f64,
                state.global_mean,
                state.ice_line_north,
                state.ice_line_south,
                state.ice_area,
                model.mean(&sunlight),
                model.mean(&state.absorbed),
                model.mean(&state.emitted),
                state.iterations as f64,
            ],
        );
        self.set(OUT_LATITUDE, model.latitude().to_vec());
        self.set(OUT_EDGES, model.edges().to_vec());
        self.set(OUT_AREA, model.area().to_vec());
        self.set(OUT_INSOLATION, sunlight);
        self.set(OUT_TEMPERATURE, state.temperature);
        self.set(OUT_ALBEDO, state.albedo);
        self.set(OUT_ABSORBED, state.absorbed);
        self.set(OUT_EMITTED, state.emitted);
        self.set(OUT_TRANSPORT, state.transport);
    }
}

fn finish(result: Result<Output, String>) -> *mut Output {
    match result {
        Ok(output) => Box::into_raw(Box::new(output)),
        Err(message) => {
            if let Ok(mut slot) = LAST_ERROR.lock() {
                *slot = message;
            }
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// `ptr` must point to `len` readable, aligned numbers, or `len` must be zero.
unsafe fn numbers<'a>(ptr: *const f64, len: usize) -> Result<&'a [f64], String> {
    if len == 0 {
        return Ok(&[]);
    }
    if ptr.is_null() {
        return Err("null pointer for numbers".into());
    }
    Ok(std::slice::from_raw_parts(ptr, len))
}

/// Selectors of a start: 0 hot, 1 today, 2 snowball, 3 the given profile.
fn start(kind: u32, given: &[f64]) -> Result<Start<'_>, String> {
    Ok(match kind {
        0 => Start::Hot,
        1 => Start::Today,
        2 => Start::Snowball,
        3 => Start::Given(given),
        other => return Err(format!("unknown start {other}")),
    })
}

/// The interface version, [`ABI_VERSION`].
#[no_mangle]
pub extern "C" fn wdm_ebm_abi_version() -> u32 {
    ABI_VERSION
}

/// Allocate `len` bytes, aligned for `f64`. Returns null if `len` is zero.
#[no_mangle]
pub extern "C" fn wdm_ebm_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    match std::alloc::Layout::from_size_align(len, 8) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { std::alloc::alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Release a buffer from [`wdm_ebm_alloc`].
///
/// # Safety
/// `ptr` must come from `wdm_ebm_alloc(len)` with the same `len` and must not
/// be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len != 0 {
        if let Ok(layout) = std::alloc::Layout::from_size_align(len, 8) {
            std::alloc::dealloc(ptr, layout);
        }
    }
}

/// Pointer to the last error message (UTF-8, not NUL-terminated).
#[no_mangle]
pub extern "C" fn wdm_ebm_last_error_ptr() -> *const u8 {
    LAST_ERROR.lock().map_or(std::ptr::null(), |s| s.as_ptr())
}

/// Length in bytes of the last error message.
#[no_mangle]
pub extern "C" fn wdm_ebm_last_error_len() -> usize {
    LAST_ERROR.lock().map_or(0, |s| s.len())
}

/// Number of latitude model parameters, [`Params::COUNT`].
#[no_mangle]
pub extern "C" fn wdm_ebm_params_len() -> usize {
    Params::COUNT
}

/// Write the default parameters, in the order of the fields of [`Params`].
///
/// # Safety
/// `out` must point to [`Params::COUNT`] writable, aligned numbers.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_default_params(out: *mut f64) {
    if !out.is_null() {
        std::slice::from_raw_parts_mut(out, Params::COUNT)
            .copy_from_slice(&Params::default().to_array());
    }
}

/// [`LatitudeModel::equilibrium`]. Fills the arrays of a state.
///
/// # Safety
/// Each pointer must point to as many numbers as its length says.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_equilibrium(
    params: *const f64,
    params_len: usize,
    bands: usize,
    start_kind: u32,
    given: *const f64,
    given_len: usize,
) -> *mut Output {
    finish((|| {
        let model = LatitudeModel::new(Params::from_slice(numbers(params, params_len)?)?, bands)?;
        let state = model.equilibrium(start(start_kind, numbers(given, given_len)?)?)?;
        let mut output = Output::new();
        output.set_state(&model, state);
        Ok(output)
    })())
}

/// [`LatitudeModel::transient`]. Fills the arrays of the last state and the
/// histories.
///
/// # Safety
/// Each pointer must point to as many numbers as its length says.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_transient(
    params: *const f64,
    params_len: usize,
    bands: usize,
    start_kind: u32,
    given: *const f64,
    given_len: usize,
    step_years: f64,
    steps: usize,
) -> *mut Output {
    finish((|| {
        let model = LatitudeModel::new(Params::from_slice(numbers(params, params_len)?)?, bands)?;
        let start = start(start_kind, numbers(given, given_len)?)?;
        let (state, history) = model.transient(start, step_years, steps)?;
        let mut output = Output::new();
        output.set_state(&model, state);
        output.set(OUT_YEARS, history.years);
        output.set(OUT_MEAN_HISTORY, history.global_mean);
        output.set(OUT_ICE_LINE_HISTORY, history.ice_line);
        output.set(OUT_IMBALANCE_HISTORY, history.imbalance);
        Ok(output)
    })())
}

/// [`LatitudeModel::sweep`]. `variable` is 0 for the solar constant and 1 for
/// CO₂. Fills the sweep arrays and the tipping points.
///
/// # Safety
/// Each pointer must point to as many numbers as its length says.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_sweep(
    params: *const f64,
    params_len: usize,
    bands: usize,
    start_kind: u32,
    variable: u32,
    first: f64,
    last: f64,
    points: usize,
) -> *mut Output {
    finish((|| {
        let model = LatitudeModel::new(Params::from_slice(numbers(params, params_len)?)?, bands)?;
        let variable = match variable {
            0 => SweepVariable::SolarConstant,
            1 => SweepVariable::Co2,
            other => return Err(format!("unknown sweep variable {other}")),
        };
        let sweep = model.sweep(variable, first, last, points, start(start_kind, &[])?)?;
        let mut output = Output::new();
        let [out, back] = sweep.legs;
        output.set(OUT_SWEEP_VALUES, sweep.values);
        output.set(OUT_SWEEP_MEAN, [out.global_mean, back.global_mean].concat());
        output.set(OUT_SWEEP_ICE_LINE, [out.ice_line, back.ice_line].concat());
        let tippings = sweep.tippings.iter().flat_map(|t| {
            [
                t.leg as f64,
                t.at,
                t.from as u32 as f64,
                t.to as u32 as f64,
                t.mean_before,
                t.mean_after,
                t.ice_line_before,
                t.ice_line_after,
            ]
        });
        output.set(OUT_TIPPINGS, tippings.collect());
        Ok(output)
    })())
}

/// [`TwoLayer::run`] with its metrics. `doubling_forcing` is the forcing of a
/// doubling of CO₂, for ECS and TCR.
///
/// # Safety
/// `forcing` must point to `len` readable, aligned numbers.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_two_layer(
    surface_capacity: f64,
    deep_capacity: f64,
    feedback: f64,
    exchange: f64,
    efficacy: f64,
    doubling_forcing: f64,
    forcing: *const f64,
    len: usize,
    step_years: f64,
) -> *mut Output {
    finish((|| {
        let model = TwoLayer {
            surface_capacity,
            deep_capacity,
            feedback,
            exchange,
            efficacy,
        };
        let run = model.run(numbers(forcing, len)?, step_years)?;
        let modes = model.modes();
        let mut output = Output::new();
        output.set(OUT_SURFACE, run.surface);
        output.set(OUT_DEEP, run.deep);
        output.set(OUT_IMBALANCE, run.imbalance);
        output.set(OUT_FAST, run.fast);
        output.set(OUT_SLOW, run.slow);
        let metrics = vec![
            model.ecs(doubling_forcing),
            model.tcr(doubling_forcing),
            modes.fast_time,
            modes.slow_time,
            modes.fast_share,
            modes.slow_share,
        ];
        crate::check_finite(&metrics)?;
        output.set(OUT_METRICS, metrics);
        Ok(output)
    })())
}

/// Length of an array of an output; zero if it was not filled.
///
/// # Safety
/// `output` must be a live output.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_output_len(output: *const Output, which: u32) -> usize {
    (&*output).0.get(which as usize).map_or(0, Vec::len)
}

/// Pointer to an array of an output.
///
/// # Safety
/// `output` must be a live output.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_output_ptr(output: *const Output, which: u32) -> *const f64 {
    (&*output)
        .0
        .get(which as usize)
        .map_or(std::ptr::null(), |v| v.as_ptr())
}

/// Release an output.
///
/// # Safety
/// `output` must come from one of the functions above and not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_ebm_output_free(output: *mut Output) {
    if !output.is_null() {
        drop(Box::from_raw(output));
    }
}
