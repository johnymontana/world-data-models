//! C interface for one thread per instance. The caller owns the input
//! buffer and the returned output. A null output signals failure. Read the
//! error before the next failing call. See `js/wdm-sd.mjs` for an example.

use std::sync::Mutex;

use crate::{run, MAX_WORDS};

static LAST_ERROR: Mutex<String> = Mutex::new(String::new());

/// A run in time-major order, held until [`wdm_sd_output_free`].
pub struct Output(Vec<f64>);

/// Interface version expected by the JavaScript wrapper.
#[no_mangle]
pub extern "C" fn wdm_sd_abi_version() -> u32 {
    1
}

/// Allocate a program of `len` f64 words. Returns null for invalid lengths.
#[no_mangle]
pub extern "C" fn wdm_sd_alloc(len: usize) -> *mut f64 {
    if len == 0 || len > MAX_WORDS {
        return std::ptr::null_mut();
    }
    Box::into_raw(vec![0.0; len].into_boxed_slice()).cast()
}

/// Release a program.
///
/// # Safety
/// `ptr` must be a live buffer returned by [`wdm_sd_alloc`] for this length.
/// Do not use the buffer after this call.
#[no_mangle]
pub unsafe extern "C" fn wdm_sd_free(ptr: *mut f64, len: usize) {
    if !ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}

/// Run a program, borrowing the input only for this call.
///
/// # Safety
/// A non-null `ptr` must point to `len` readable, aligned f64 words.
#[no_mangle]
pub unsafe extern "C" fn wdm_sd_run(ptr: *const f64, len: usize) -> *mut Output {
    let result = if ptr.is_null() || len > MAX_WORDS {
        Err("missing or oversized program".into())
    } else {
        run(std::slice::from_raw_parts(ptr, len))
    };
    match result {
        Ok(values) => Box::into_raw(Box::new(Output(values))),
        Err(reason) => {
            if let Ok(mut last) = LAST_ERROR.lock() {
                *last = reason;
            }
            std::ptr::null_mut()
        }
    }
}

/// Message in UTF-8, valid until the next failing call.
#[no_mangle]
pub extern "C" fn wdm_sd_last_error_ptr() -> *const u8 {
    LAST_ERROR.lock().map_or(std::ptr::null(), |s| s.as_ptr())
}

/// Message length in bytes.
#[no_mangle]
pub extern "C" fn wdm_sd_last_error_len() -> usize {
    LAST_ERROR.lock().map_or(0, |s| s.len())
}

/// Pointer to the values, valid as long as the output is live.
///
/// # Safety
/// `output` must be a live output from [`wdm_sd_run`].
#[no_mangle]
pub unsafe extern "C" fn wdm_sd_output_ptr(output: *const Output) -> *const f64 {
    (&*output).0.as_ptr()
}

/// Output length in f64 words.
///
/// # Safety
/// `output` must be a live output from [`wdm_sd_run`].
#[no_mangle]
pub unsafe extern "C" fn wdm_sd_output_len(output: *const Output) -> usize {
    (&*output).0.len()
}

/// Release an output.
///
/// # Safety
/// `output` must come from [`wdm_sd_run`] and must not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_sd_output_free(output: *mut Output) {
    if !output.is_null() {
        drop(Box::from_raw(output));
    }
}
