//! A port of the FaIR reduced-complexity climate model, laid out for running
//! large ensembles quickly, natively or in WebAssembly.
//!
//! FaIR (Finite-amplitude Impulse Response) turns emissions of greenhouse
//! gases and short-lived forcers into concentrations, effective radiative
//! forcing and global mean temperature. It is the simple climate model
//! behind much of the IPCC Sixth Assessment Report's scenario assessment.
//! It is described in
//!
//! * Leach, N. J. et al. (2021), *FaIRv2.0.0: a generalized impulse response
//!   model for climate uncertainty and future scenario exploration*,
//!   Geosci. Model Dev. 14, 3007–3036, <https://doi.org/10.5194/gmd-14-3007-2021>
//! * Smith, C. et al. (2024), *fair-calibrate v1.4.1: calibration,
//!   constraining and validation of the FaIR simple climate model for
//!   reliable future climate projections*, Geosci. Model Dev. 17, 8569–8592,
//!   <https://doi.org/10.5194/gmd-17-8569-2024>
//!
//! and implemented in Python at <https://github.com/OMS-NetZero/FAIR>
//! (Apache-2.0). This crate is an independent implementation of the
//! emissions-driven model with annual steps. It is tested against the
//! Python package, versions 2.2.5 and 2.3.0, to a relative error below
//! 1e-10 on every output (see `validation/fair` in the repository, and
//! [`Reference`] for what the two versions differ in). It has no
//! dependencies.
//!
//! # What a run computes
//!
//! For each ensemble member (one set of parameters) and each year:
//! concentrations of the greenhouse gases from their emissions, effective
//! radiative forcing of every species, and the temperature of the surface
//! and deeper ocean layers, with the diagnostics that follow from them
//! (airborne emissions and fraction, ocean heat content, top-of-atmosphere
//! imbalance, climate sensitivity). Internal variability can be switched on
//! with [`Noise::Seeded`]; its random numbers come from this crate's own
//! generator ([`rng`]) and are not those NumPy would draw.
//!
//! # A run in five lines
//!
//! ```no_run
//! use wdm_fair::{Ensemble, OutputSpec, RunOptions, Scenario, SpeciesTable};
//! # fn read(_: &str) -> String { String::new() }
//! let species = SpeciesTable::from_csv(&read("species_configs_properties.csv"))?;
//! let ensemble = Ensemble::from_fair_calibrate_csv(species, &read("calibrated_constrained_parameters.csv"))?;
//! let scenario = Scenario::from_csv(
//!     ensemble.species(),
//!     &[&read("emissions_historical.csv"), &read("emissions_ssp245.csv")],
//!     &read("forcing_solar_volcanic.csv"),
//! )?;
//! let options = RunOptions { outputs: OutputSpec::climate(), ..RunOptions::default() };
//! let out = ensemble.run(&scenario, &options)?;
//! // surface warming of member 0 at the last timebound
//! let last = out.n_timebounds - 1;
//! println!("{:.2} K", out.temperature[last * out.n_layers]);
//! # Ok::<(), wdm_fair::Error>(())
//! ```
//!
//! # Where to read
//!
//! * [`model`] — the yearly step: gas cycle, forcing, and the order of
//!   operations.
//! * [`energy_balance`] — the ocean layer model that turns forcing into
//!   warming, and how climate sensitivity follows from its parameters.
//! * [`ensemble`] — members, calibrations and the layout of results.
//! * [`scenario`] — emissions and prescribed forcing.
//! * [`ffi`] — the C interface used from JavaScript.
//!
//! # Inputs the model has no answer for
//!
//! Missing, duplicated or out-of-order input is an error, and so is a species
//! without a value for a property the model reads. Emissions that drive a run
//! out of the model's domain, such as removing more of a gas than the
//! atmosphere holds, are not: the run finishes with the numbers Python FaIR
//! gives, and [`Outputs::nonphysical_from`] says from which year they mean
//! nothing. Check it when emissions have been edited.
//!
//! # What is not here
//!
//! Concentration-driven and forcing-driven greenhouse gases, timesteps
//! other than one year, the Etminan (2016), Myhre (1998) and Leach (2021)
//! forcing formulas, and the Stevens (2015) and Leach (2021) aerosol–cloud
//! forms. The standard AR6-style calibration uses none of them.

#![warn(missing_docs)]

pub mod constants;
pub mod energy_balance;
pub mod ensemble;
pub mod ffi;
pub mod linalg;
pub mod model;
pub mod rng;
pub mod scenario;
pub mod species;
pub mod sum;
pub mod table;

pub use energy_balance::{ClimateConfig, EnergyBalance};
pub use ensemble::{Ensemble, Member, Noise, OutputSpec, Outputs, PrescribedTerm, RunOptions};
pub use model::{Ch4Method, Reference};
pub use scenario::Scenario;
pub use species::{InputMode, Property, SpeciesKind, SpeciesTable};

/// An error from reading input or setting up a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(String);

impl Error {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    /// The message.
    pub fn message(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// A vector of `n` copies of `value`, or an error if there is no memory for
/// it. Used for the large arrays of a run, whose size the caller decides.
pub(crate) fn try_filled(n: usize, value: f64) -> Result<Vec<f64>, Error> {
    let mut out = Vec::new();
    out.try_reserve_exact(n)
        .map_err(|_| Error::new(format!("out of memory: cannot allocate {n} values")))?;
    out.resize(n, value);
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_impossible_allocation_is_an_error() {
        assert_eq!(super::try_filled(3, 1.5).unwrap(), [1.5; 3]);
        // more bytes than an allocation may have on any platform
        let e = super::try_filled(usize::MAX / 8, 0.0).unwrap_err();
        assert!(e.message().contains("out of memory"), "{e}");
    }
}
