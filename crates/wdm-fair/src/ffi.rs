//! A C interface, for WebAssembly and other hosts.
//!
//! The functions here are exported unmangled from the `cdylib` build. There
//! is no binding generator: the interface is plain C, with objects passed as
//! opaque pointers and arrays as pointer and length. `js/wdm-fair.mjs` wraps
//! it for JavaScript.
//!
//! # Conventions
//!
//! * Text is UTF-8, passed as pointer and length in bytes, not
//!   NUL-terminated.
//! * To pass data in, get a buffer with [`wdm_fair_alloc`], write to it, call
//!   the function, then release it with [`wdm_fair_free`]. Inputs are copied
//!   or parsed during the call and not kept.
//! * Constructors return a null pointer on failure; other fallible
//!   functions return a negative number. The message is then available from
//!   [`wdm_fair_last_error_ptr`] and [`wdm_fair_last_error_len`] until the
//!   next failing call.
//! * Running out of memory for a run's outputs, for a copy of a scenario or
//!   in [`wdm_fair_alloc`] is such a failure. Anywhere else (small working
//!   arrays, parsed tables) it aborts, which in WebAssembly is a trap: a
//!   `RuntimeError` in JavaScript. After a trap, discard the instance.
//! * Every object returned by a constructor must be released with the
//!   matching `_free` function. Pointers into an object (its output arrays,
//!   a scenario's emissions) are valid until the object is freed. In
//!   WebAssembly, re-create typed-array views after any call that may
//!   allocate, because the memory may have grown.
//! * The library keeps no global state other than the last error message
//!   and is not safe to call from several threads on the same objects.

use std::sync::Mutex;

use crate::{Ensemble, Noise, OutputSpec, Outputs, Reference, RunOptions, Scenario, SpeciesTable};

/// Version of this interface; changes when a function's meaning changes.
pub const ABI_VERSION: u32 = 1;

/// Output selector: temperature of each layer, `[member][timebound][layer]`.
pub const OUT_TEMPERATURE: u32 = 0;
/// Output selector: total forcing, `[member][timebound]`.
pub const OUT_FORCING_SUM: u32 = 1;
/// Output selector: top-of-atmosphere imbalance, `[member][timebound]`.
pub const OUT_TOA_IMBALANCE: u32 = 2;
/// Output selector: ocean heat content change, `[member][timebound]`.
pub const OUT_OCEAN_HEAT_CONTENT_CHANGE: u32 = 3;
/// Output selector: stochastic forcing, `[member][timebound]`.
pub const OUT_STOCHASTIC_FORCING: u32 = 4;
/// Output selector: forcing by species, `[member][timebound][species]`.
pub const OUT_SPECIES_FORCING: u32 = 5;
/// Output selector: concentrations, `[member][timebound][species]`.
pub const OUT_CONCENTRATION: u32 = 6;
/// Output selector: airborne emissions, `[member][timebound][species]`.
pub const OUT_AIRBORNE_EMISSIONS: u32 = 7;
/// Output selector: airborne fraction, `[member][timebound][species]`.
pub const OUT_AIRBORNE_FRACTION: u32 = 8;
/// Output selector: equilibrium climate sensitivity, `[member]`.
pub const OUT_ECS: u32 = 9;
/// Output selector: transient climate response, `[member]`.
pub const OUT_TCR: u32 = 10;
/// Output selector: the year from which a member's results mean nothing, +∞
/// if there is none, `[member]`. See [`Outputs::nonphysical_from`].
pub const OUT_NONPHYSICAL_FROM: u32 = 11;

static LAST_ERROR: Mutex<String> = Mutex::new(String::new());

fn set_error(message: impl Into<String>) {
    if let Ok(mut slot) = LAST_ERROR.lock() {
        *slot = message.into();
    }
}

/// # Safety
/// `ptr` must point to `len` readable bytes, or `len` must be zero.
unsafe fn text<'a>(ptr: *const u8, len: usize) -> Result<&'a str, String> {
    if len == 0 {
        return Ok("");
    }
    if ptr.is_null() {
        return Err("null pointer for text".into());
    }
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len))
        .map_err(|_| "text is not UTF-8".to_string())
}

/// The interface version, [`ABI_VERSION`].
#[no_mangle]
pub extern "C" fn wdm_fair_abi_version() -> u32 {
    ABI_VERSION
}

/// Allocate `len` bytes, aligned for `f64`. Returns null if `len` is zero.
#[no_mangle]
pub extern "C" fn wdm_fair_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    match std::alloc::Layout::from_size_align(len, 8) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { std::alloc::alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Release a buffer from [`wdm_fair_alloc`].
///
/// # Safety
/// `ptr` must come from `wdm_fair_alloc(len)` with the same `len` and must
/// not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len != 0 {
        if let Ok(layout) = std::alloc::Layout::from_size_align(len, 8) {
            std::alloc::dealloc(ptr, layout);
        }
    }
}

/// Pointer to the last error message (UTF-8, not NUL-terminated).
#[no_mangle]
pub extern "C" fn wdm_fair_last_error_ptr() -> *const u8 {
    LAST_ERROR.lock().map_or(std::ptr::null(), |s| s.as_ptr())
}

/// Length in bytes of the last error message.
#[no_mangle]
pub extern "C" fn wdm_fair_last_error_len() -> usize {
    LAST_ERROR.lock().map_or(0, |s| s.len())
}

/// An ensemble together with text kept for the host.
pub struct EnsembleHandle {
    ensemble: Ensemble,
    species_names: String,
}

/// Build an ensemble from a species table and a fair-calibrate posterior,
/// both as CSV text. See [`SpeciesTable::from_csv`] and
/// [`Ensemble::from_fair_calibrate_csv`].
///
/// # Safety
/// Each pointer must point to as many readable bytes as its length says.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_ensemble_new(
    species_csv: *const u8,
    species_len: usize,
    calibration_csv: *const u8,
    calibration_len: usize,
) -> *mut EnsembleHandle {
    let build = || -> Result<EnsembleHandle, String> {
        let species =
            SpeciesTable::from_csv(text(species_csv, species_len)?).map_err(|e| e.to_string())?;
        let ensemble =
            Ensemble::from_fair_calibrate_csv(species, text(calibration_csv, calibration_len)?)
                .map_err(|e| e.to_string())?;
        let species_names = ensemble.species().names().join("\n");
        Ok(EnsembleHandle {
            ensemble,
            species_names,
        })
    };
    match build() {
        Ok(handle) => Box::into_raw(Box::new(handle)),
        Err(message) => {
            set_error(message);
            std::ptr::null_mut()
        }
    }
}

/// Release an ensemble.
///
/// # Safety
/// `ensemble` must come from [`wdm_fair_ensemble_new`] and not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_ensemble_free(ensemble: *mut EnsembleHandle) {
    if !ensemble.is_null() {
        drop(Box::from_raw(ensemble));
    }
}

/// Number of members.
///
/// # Safety
/// `ensemble` must be a live ensemble.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_ensemble_len(ensemble: *const EnsembleHandle) -> usize {
    (&*ensemble).ensemble.len()
}

/// Number of species.
///
/// # Safety
/// `ensemble` must be a live ensemble.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_species_count(ensemble: *const EnsembleHandle) -> usize {
    (&*ensemble).ensemble.species().len()
}

/// Pointer to the species names, joined by newlines, in index order.
///
/// # Safety
/// `ensemble` must be a live ensemble.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_species_names_ptr(ensemble: *const EnsembleHandle) -> *const u8 {
    (&*ensemble).species_names.as_ptr()
}

/// Length in bytes of the text at [`wdm_fair_species_names_ptr`].
///
/// # Safety
/// `ensemble` must be a live ensemble.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_species_names_len(ensemble: *const EnsembleHandle) -> usize {
    (&*ensemble).species_names.len()
}

/// Read a scenario from CSV text: one or two emissions tables (history and
/// future; pass a zero length for the second to give everything in one
/// table) and a table of forcing series. See [`Scenario::from_csv`].
///
/// # Safety
/// `ensemble` must be a live ensemble and each pointer must point to as
/// many readable bytes as its length says.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_new(
    ensemble: *const EnsembleHandle,
    emissions_csv: *const u8,
    emissions_len: usize,
    more_emissions_csv: *const u8,
    more_emissions_len: usize,
    forcing_csv: *const u8,
    forcing_len: usize,
) -> *mut Scenario {
    let build = || -> Result<Scenario, String> {
        let first = text(emissions_csv, emissions_len)?;
        let second = text(more_emissions_csv, more_emissions_len)?;
        let parts: &[&str] = if second.is_empty() {
            &[first]
        } else {
            &[first, second]
        };
        Scenario::from_csv(
            (&*ensemble).ensemble.species(),
            parts,
            text(forcing_csv, forcing_len)?,
        )
        .map_err(|e| e.to_string())
    };
    match build() {
        Ok(scenario) => Box::into_raw(Box::new(scenario)),
        Err(message) => {
            set_error(message);
            std::ptr::null_mut()
        }
    }
}

/// Copy a scenario, for editing one copy while keeping the original.
/// Returns null if there is no memory for it.
///
/// # Safety
/// `scenario` must be a live scenario.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_clone(scenario: *const Scenario) -> *mut Scenario {
    match (&*scenario).try_clone() {
        Ok(copy) => Box::into_raw(Box::new(copy)),
        Err(e) => {
            set_error(e.to_string());
            std::ptr::null_mut()
        }
    }
}

/// Release a scenario.
///
/// # Safety
/// `scenario` must come from this library and not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_free(scenario: *mut Scenario) {
    if !scenario.is_null() {
        drop(Box::from_raw(scenario));
    }
}

/// Number of timebounds: years of emissions plus one.
///
/// # Safety
/// `scenario` must be a live scenario.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_timebounds(scenario: *const Scenario) -> usize {
    (&*scenario).n_timebounds()
}

/// The year of the first timebound.
///
/// # Safety
/// `scenario` must be a live scenario.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_start_year(scenario: *const Scenario) -> f64 {
    (&*scenario).start_year()
}

/// Pointer to the scenario's emissions, `[timepoint * n_species + species]`,
/// `(timebounds − 1) * n_species` values. They may be edited in place; call
/// [`wdm_fair_scenario_refresh`] afterwards. Total CO₂ is overwritten by the
/// refresh with the sum of its fossil and land-use parts.
///
/// Edits can take a run out of the model's domain without an error; read
/// [`OUT_NONPHYSICAL_FROM`] after running an edited scenario.
///
/// # Safety
/// `scenario` must be a live scenario.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_emissions_ptr(scenario: *mut Scenario) -> *mut f64 {
    (&mut *scenario).emissions_mut().as_mut_ptr()
}

/// Recompute total CO₂ and cumulative emissions after editing emissions.
///
/// # Safety
/// `scenario` must be a live scenario.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_refresh(scenario: *mut Scenario) {
    (&mut *scenario).refresh();
}

/// Replace (or add) a prescribed forcing series of the scenario, such as
/// `solar_erf`. `values` holds one finite number per timebound. Returns 0, or −1
/// on failure.
///
/// # Safety
/// `scenario` must be a live scenario, `name` must point to `name_len`
/// bytes and `values` to `values_len` numbers.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_scenario_set_forcing_series(
    scenario: *mut Scenario,
    name: *const u8,
    name_len: usize,
    values: *const f64,
    values_len: usize,
) -> i32 {
    let result = text(name, name_len).and_then(|name| {
        let values = if values_len == 0 {
            &[][..]
        } else {
            std::slice::from_raw_parts(values, values_len)
        };
        (&mut *scenario)
            .set_forcing_series(name, values.to_vec())
            .map_err(|e| e.to_string())
    });
    match result {
        Ok(()) => 0,
        Err(message) => {
            set_error(message);
            -1
        }
    }
}

/// Run `member_count` members starting at `member_start` through a scenario.
///
/// * `reference`: 22 to follow FaIR 2.2, 23 (or 0) to follow FaIR 2.3; see
///   [`Reference`].
/// * `noise`: 0 for a deterministic run, 1 for internal variability from the
///   crate's seeded generator.
/// * `outputs`: which outputs to keep, as a sum of `1 << selector` over the
///   `OUT_*` selectors 0 to 8. The per-member outputs (climate sensitivity
///   and [`OUT_NONPHYSICAL_FROM`]) are always returned.
/// * `species`: indices of the species to keep per-species outputs for.
///
/// Returns the results, to be read with [`wdm_fair_output_ptr`] and released
/// with [`wdm_fair_output_free`]; null on failure.
///
/// # Safety
/// `ensemble` and `scenario` must be live objects and `species` must point
/// to `species_len` indices (or `species_len` must be zero).
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_run(
    ensemble: *const EnsembleHandle,
    scenario: *const Scenario,
    member_start: usize,
    member_count: usize,
    reference: u32,
    noise: u32,
    outputs: u32,
    species: *const u32,
    species_len: usize,
) -> *mut Outputs {
    let run = || -> Result<Outputs, String> {
        let reference = match reference {
            22 => Reference::V2_2,
            0 | 23 => Reference::V2_3,
            other => return Err(format!("unknown reference {other}; use 22 or 23")),
        };
        let noise = match noise {
            0 => Noise::Off,
            1 => Noise::Seeded,
            other => return Err(format!("unknown noise mode {other}; use 0 or 1")),
        };
        let list: Vec<usize> = if species_len == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(species, species_len)
                .iter()
                .map(|&s| s as usize)
                .collect()
        };
        let on = |selector: u32| outputs & (1 << selector) != 0;
        let per_species = |selector: u32| {
            if on(selector) {
                list.clone()
            } else {
                Vec::new()
            }
        };
        let options = RunOptions {
            reference,
            noise,
            outputs: OutputSpec {
                temperature: on(OUT_TEMPERATURE),
                forcing_sum: on(OUT_FORCING_SUM),
                toa_imbalance: on(OUT_TOA_IMBALANCE),
                ocean_heat_content_change: on(OUT_OCEAN_HEAT_CONTENT_CHANGE),
                stochastic_forcing: on(OUT_STOCHASTIC_FORCING),
                species_forcing: per_species(OUT_SPECIES_FORCING),
                concentration: per_species(OUT_CONCENTRATION),
                airborne_emissions: per_species(OUT_AIRBORNE_EMISSIONS),
                airborne_fraction: per_species(OUT_AIRBORNE_FRACTION),
            },
            ..RunOptions::default()
        };
        let end = member_start
            .checked_add(member_count)
            .ok_or("member range overflows")?;
        (*ensemble)
            .ensemble
            .run_members(&*scenario, member_start..end, &options)
            .map_err(|e| e.to_string())
    };
    match run() {
        Ok(out) => Box::into_raw(Box::new(out)),
        Err(message) => {
            set_error(message);
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// `outputs` must be a live result.
unsafe fn output<'a>(outputs: *const Outputs, which: u32) -> &'a [f64] {
    let out = &*outputs;
    match which {
        OUT_TEMPERATURE => &out.temperature,
        OUT_FORCING_SUM => &out.forcing_sum,
        OUT_TOA_IMBALANCE => &out.toa_imbalance,
        OUT_OCEAN_HEAT_CONTENT_CHANGE => &out.ocean_heat_content_change,
        OUT_STOCHASTIC_FORCING => &out.stochastic_forcing,
        OUT_SPECIES_FORCING => &out.species_forcing,
        OUT_CONCENTRATION => &out.concentration,
        OUT_AIRBORNE_EMISSIONS => &out.airborne_emissions,
        OUT_AIRBORNE_FRACTION => &out.airborne_fraction,
        OUT_ECS => &out.ecs,
        OUT_TCR => &out.tcr,
        OUT_NONPHYSICAL_FROM => &out.nonphysical_from,
        _ => &[],
    }
}

/// Pointer to one output array; see the `OUT_*` selectors for layouts.
///
/// # Safety
/// `outputs` must be a live result.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_output_ptr(outputs: *const Outputs, which: u32) -> *const f64 {
    output(outputs, which).as_ptr()
}

/// Number of values in one output array (zero if it was not requested).
///
/// # Safety
/// `outputs` must be a live result.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_output_len(outputs: *const Outputs, which: u32) -> usize {
    output(outputs, which).len()
}

/// Copy one output array into a caller's buffer of `capacity` values.
/// Returns the number of values copied, or −1 if the buffer is too small.
///
/// # Safety
/// `outputs` must be a live result and `destination` must have room for
/// `capacity` values.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_output_copy(
    outputs: *const Outputs,
    which: u32,
    destination: *mut f64,
    capacity: usize,
) -> isize {
    let source = output(outputs, which);
    if source.len() > capacity {
        set_error("output buffer too small");
        return -1;
    }
    std::ptr::copy_nonoverlapping(source.as_ptr(), destination, source.len());
    source.len() as isize
}

/// Number of ocean layers in the results.
///
/// # Safety
/// `outputs` must be a live result.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_output_layers(outputs: *const Outputs) -> usize {
    (&*outputs).n_layers
}

/// Release results.
///
/// # Safety
/// `outputs` must come from [`wdm_fair_run`] and not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_fair_output_free(outputs: *mut Outputs) {
    if !outputs.is_null() {
        drop(Box::from_raw(outputs));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_are_reported() {
        let bad = "name,type\n";
        // SAFETY: the pointers and lengths describe live strings.
        let handle =
            unsafe { wdm_fair_ensemble_new(bad.as_ptr(), bad.len(), bad.as_ptr(), bad.len()) };
        assert!(handle.is_null());
        let len = wdm_fair_last_error_len();
        // SAFETY: the pointer and length describe the stored message.
        let message = unsafe { std::slice::from_raw_parts(wdm_fair_last_error_ptr(), len) };
        assert!(std::str::from_utf8(message).unwrap().contains("column"));
    }

    #[test]
    fn alloc_round_trip() {
        let p = wdm_fair_alloc(64);
        assert!(!p.is_null() && (p as usize).is_multiple_of(8));
        // SAFETY: allocated just above with the same length.
        unsafe { wdm_fair_free(p, 64) };
        assert!(wdm_fair_alloc(0).is_null());
    }
}
