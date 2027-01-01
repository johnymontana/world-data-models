//! A C interface, for WebAssembly and other hosts, in the manner of
//! `wdm-fair`: no binding generator, objects as opaque pointers.
//! `js/wdm-inundation.mjs` wraps it for JavaScript.
//!
//! # Conventions
//!
//! * Make a [`Grid`] with [`wdm_inundation_grid_new`], write `rows * cols`
//!   values to each of its three arrays, and hand it to
//!   [`wdm_inundation_connect`], which always takes it, also when it fails.
//!   The grid is written in place so that a large one is not held twice.
//! * A function that fails returns null. The reason is then available from
//!   [`wdm_inundation_last_error_name_ptr`] (one of [`Error::name`]) and
//!   [`wdm_inundation_last_error_ptr`], with their lengths, until the next
//!   failure.
//! * In WebAssembly, re-create typed-array views after any call that may
//!   allocate.
//! * Not safe to call from several threads on the same objects.

use std::sync::Mutex;

use crate::{Bounds, Connected, Error, Grid, Neighbours};

/// Version of this interface; changes when a function's meaning changes.
pub const ABI_VERSION: u32 = 1;

static LAST_ERROR: Mutex<(&'static str, String)> = Mutex::new(("", String::new()));

fn or_null<T>(result: Result<*mut T, Error>) -> *mut T {
    result.unwrap_or_else(|error| {
        if let Ok(mut last) = LAST_ERROR.lock() {
            *last = (error.name(), error.to_string());
        }
        std::ptr::null_mut()
    })
}

/// A connected grid with room for the last answers.
pub struct Model {
    connected: Connected,
    flooded: [f64; 2],
    depth: Vec<f32>,
}

/// The interface version, [`ABI_VERSION`].
#[no_mangle]
pub extern "C" fn wdm_inundation_abi_version() -> u32 {
    ABI_VERSION
}

/// Pointer to the name of the last error (ASCII, not NUL-terminated).
#[no_mangle]
pub extern "C" fn wdm_inundation_last_error_name_ptr() -> *const u8 {
    LAST_ERROR.lock().map_or(std::ptr::null(), |e| e.0.as_ptr())
}

/// Length in bytes of the name of the last error.
#[no_mangle]
pub extern "C" fn wdm_inundation_last_error_name_len() -> usize {
    LAST_ERROR.lock().map_or(0, |e| e.0.len())
}

/// Pointer to the last error message (UTF-8, not NUL-terminated).
#[no_mangle]
pub extern "C" fn wdm_inundation_last_error_ptr() -> *const u8 {
    LAST_ERROR.lock().map_or(std::ptr::null(), |e| e.1.as_ptr())
}

/// Length in bytes of the last error message.
#[no_mangle]
pub extern "C" fn wdm_inundation_last_error_len() -> usize {
    LAST_ERROR.lock().map_or(0, |e| e.1.len())
}

/// How often the priority queue has run, [`crate::queue_runs`].
#[no_mangle]
pub extern "C" fn wdm_inundation_queue_runs() -> u32 {
    crate::queue_runs()
}

/// A grid of zeros without sea. Null if it is empty or too large.
#[no_mangle]
pub extern "C" fn wdm_inundation_grid_new(rows: usize, cols: usize) -> *mut Grid {
    or_null(Grid::zeros(rows, cols).map(|grid| Box::into_raw(Box::new(grid))))
}

/// Where to write the elevations.
///
/// # Safety
/// `grid` must be a live grid. The same holds for the next two functions.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_grid_elevation(grid: *mut Grid) -> *mut f32 {
    (&mut *grid).elevation.as_mut_ptr()
}

/// Where to write the mask of cells without data.
///
/// # Safety
/// `grid` must be a live grid.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_grid_no_data(grid: *mut Grid) -> *mut u8 {
    (&mut *grid).no_data.as_mut_ptr()
}

/// Where to write the mask of sea cells.
///
/// # Safety
/// `grid` must be a live grid.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_grid_sea(grid: *mut Grid) -> *mut u8 {
    (&mut *grid).sea.as_mut_ptr()
}

/// [`Grid::connect`], with 4 or 8 `neighbours`. Null on failure.
///
/// # Safety
/// `grid` must come from [`wdm_inundation_grid_new`] and must not be used
/// again, whether this succeeds or not.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_connect(grid: *mut Grid, neighbours: u32) -> *mut Model {
    if grid.is_null() {
        return or_null(Err(Error::NullPointer));
    }
    let grid = Box::from_raw(grid);
    or_null(
        Neighbours::try_from(neighbours)
            .and_then(|neighbours| grid.connect(neighbours))
            .map(|connected| {
                Box::into_raw(Box::new(Model {
                    connected,
                    flooded: [0.0; 2],
                    depth: Vec::new(),
                }))
            }),
    )
}

/// The connection levels, one per cell: [`Connected::levels`].
///
/// # Safety
/// `model` must be a live model.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_levels(model: *const Model) -> *const f32 {
    (&*model).connected.levels().as_ptr()
}

/// [`Connected::missing_land_cells`].
///
/// # Safety
/// `model` must be a live model.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_missing_land_cells(model: *const Model) -> usize {
    (&*model).connected.missing_land_cells()
}

/// [`Connected::flooded`]: two numbers, land cells and square metres, valid
/// until the next call with this model. Null on failure.
///
/// # Safety
/// `model` must be a live model.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_flooded(
    model: *mut Model,
    sea_level: f64,
    first_latitude: f64,
    last_latitude: f64,
    longitude_span: f64,
) -> *const f64 {
    let model = &mut *model;
    let bounds = Bounds {
        first_latitude,
        last_latitude,
        longitude_span,
    };
    or_null(model.connected.flooded(sea_level, &bounds).map(|f| {
        model.flooded = [f.land_cells as f64, f.area];
        model.flooded.as_mut_ptr()
    }))
}

/// [`Connected::depth`]: one value per cell, valid until the next call with
/// this model. Null on failure.
///
/// # Safety
/// `model` must be a live model.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_depth(model: *mut Model, sea_level: f64) -> *const f32 {
    let model = &mut *model;
    or_null(
        model
            .connected
            .depth(sea_level, &mut model.depth)
            .map(|()| model.depth.as_mut_ptr()),
    )
}

/// Release a model.
///
/// # Safety
/// `model` must come from [`wdm_inundation_connect`] and not be used again.
#[no_mangle]
pub unsafe extern "C" fn wdm_inundation_free(model: *mut Model) {
    if !model.is_null() {
        drop(Box::from_raw(model));
    }
}
