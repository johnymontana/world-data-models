//! Energy balance models: the smallest climate models that still hold together.
//!
//! * [`latitude`]: surface temperature by latitude, with diffusive heat
//!   transport and an albedo that depends on temperature. The ice-albedo
//!   feedback gives it several stable climates for the same sunlight, and
//!   tipping points between them (Budyko 1969; Sellers 1969; North 1975).
//! * [`two_layer`]: global mean temperature of a surface layer and the deep
//!   ocean under a forcing that changes in time. It separates the fast
//!   response from the slow one (Held et al. 2010; Geoffroy et al. 2013).
//! * [`insolation`]: annual mean sunlight by latitude from the orbit.
//!
//! The crate has no dependencies and uses `f64` throughout. [`ffi`] is the C
//! interface for WebAssembly; `js/wdm-ebm.mjs` wraps it.
//!
//! How the numbers are checked, and against what, is in `validation/ebm/`.

pub mod ffi;
pub mod insolation;
pub mod latitude;
pub mod two_layer;

pub use latitude::{Climate, IceEdge, LatitudeModel, Params, Start, State, Sweep, SweepVariable};
pub use two_layer::{TwoLayer, TwoLayerRun};

fn check_finite(values: &[f64]) -> Result<(), String> {
    if values.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err("the values are too large to compute with".into())
    }
}
