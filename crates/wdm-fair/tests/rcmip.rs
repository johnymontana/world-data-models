//! Comparison with the Python reference on RCMIP experiments.
//!
//! The inputs are the emissions of the RCMIP protocol v5.1.0 as published, not
//! re-harmonised like the scenario pack (`validation/fair/rcmip_inputs.py`).
//! The calibration was not made for them, so this tests the port only.
//! The three idealised runs use RCMIP's emission rows only. The template fixes
//! the other greenhouse gases at pre-industrial concentrations for both CO2
//! pulses. We infer the same condition for the bell curve from CMIP6 and the
//! RCMIP rows. The model cannot prescribe concentrations.
//!
//! The tolerances are those of `golden.rs`, written here again because
//! `validation/check.mjs` ties each limit to the file of its test.

mod common;

use std::collections::BTreeSet;

use common::{
    assert_limits, climate_outputs, exp_matches_reference, golden, load_ensemble, Errors,
};
use wdm_fair::{OutputSpec, Reference, RunOptions};

/// The tolerance the port is held to on every model output.
const TOLERANCE: f64 = 1e-10;

/// What FaIR 2.2 is held to where `exp` is not the reference's, as in `golden.rs`.
const V2_2_FOREIGN_EXP_TOLERANCE: f64 = 5e-5;

/// The outputs compared for every year.
const VARIABLES: [&str; 6] = [
    "temperature",
    "forcing_sum",
    "concentration",
    "ocean_heat_content_change",
    "toa_imbalance",
    "airborne_fraction_co2",
];

/// What the golden sets must hold; a set that lost one would otherwise pass.
const EXPERIMENTS: [&str; 5] = [
    "esm-bell-1000PgC",
    "esm-pi-CO2pulse",
    "esm-pi-cdr-pulse",
    "esm-rcp85-allGHG",
    "esm-ssp370-lowNTCF-gidden-allGHG",
];

/// Every committed member, experiment and year.
fn compare(set: &str, reference: Reference, limit: f64) {
    let golden = golden(set);
    let ensemble = load_ensemble();
    let options = RunOptions {
        reference,
        outputs: climate_outputs(&ensemble),
        ..RunOptions::default()
    };
    let mut errors = Errors::default();
    for name in EXPERIMENTS {
        let want = |variable: &str| {
            golden
                .arrays
                .iter()
                .find(|a| a.name == variable && a.scenarios == [name])
                .unwrap_or_else(|| panic!("no {variable} for {name}"))
        };
        let temperature = want("temperature");
        assert!(temperature.members.len() >= 3);
        let scenario = golden.load_scenario(&ensemble, name);
        assert_eq!(scenario.n_timebounds(), temperature.shape[2], "{name}");
        assert_eq!(
            Some(scenario.start_year() as usize),
            temperature.start_year,
            "{name}"
        );
        for (mi, &member) in temperature.members.iter().enumerate() {
            let out = ensemble
                .run_members(&scenario, member..member + 1, &options)
                .unwrap();
            let context = format!("{name} member {member}");
            let mut check = |variable: &str, got: &[f64]| {
                let per = got.len();
                let all = &want(variable).data;
                assert_eq!(all.len(), per * temperature.members.len(), "{variable}");
                errors.compare(variable, &context, got, &all[mi * per..(mi + 1) * per]);
            };
            check("temperature", &out.temperature);
            check("forcing_sum", &out.forcing_sum);
            check("concentration", &out.concentration);
            check("ocean_heat_content_change", &out.ocean_heat_content_change);
            check("toa_imbalance", &out.toa_imbalance);
            check("airborne_fraction_co2", &out.airborne_fraction);
        }
    }
    let limits = VARIABLES.map(|variable| (variable, limit));
    assert_limits(&errors, set, &golden, &limits);
}

#[test]
fn rcmip_experiments_match_fair_2_3() {
    // tolerance fair/rcmip-2.3: 1e-10
    compare("rcmip-fair-2.3", Reference::V2_3, TOLERANCE);
}

#[test]
fn rcmip_experiments_match_fair_2_2() {
    let limit = if exp_matches_reference(&golden("rcmip-fair-2.2")) {
        // tolerance fair/rcmip-2.2: 1e-10
        TOLERANCE
    } else {
        // tolerance fair/rcmip-2.2: 5e-5
        V2_2_FOREIGN_EXP_TOLERANCE
    };
    compare("rcmip-fair-2.2", Reference::V2_2, limit);
}

/// Forcing and concentration of every species at the snapshot years.
#[test]
fn every_species_matches_fair_2_3_on_rcmip_experiments() {
    let golden = golden("rcmip-fair-2.3");
    let ensemble = load_ensemble();
    let n = ensemble.species().len();
    let all: Vec<usize> = (0..n).collect();
    let options = RunOptions {
        outputs: OutputSpec {
            species_forcing: all.clone(),
            concentration: all,
            ..OutputSpec::default()
        },
        ..RunOptions::default()
    };
    let mut errors = Errors::default();
    let mut seen = BTreeSet::new();
    for want in &golden.arrays {
        let Some(variable) = want.name.strip_prefix("snapshot_") else {
            continue;
        };
        let name = &want.scenarios[0];
        assert_eq!(want.species, ensemble.species().names());
        seen.insert((variable.to_string(), name.clone()));
        let scenario = golden.load_scenario(&ensemble, name);
        for (mi, &member) in want.members.iter().enumerate() {
            let out = ensemble
                .run_members(&scenario, member..member + 1, &options)
                .unwrap();
            let got = match variable {
                "forcing" => &out.species_forcing,
                _ => &out.concentration,
            };
            for (yi, &year) in want.years.iter().enumerate() {
                let t = year - want.start_year.unwrap();
                let at = (mi * want.years.len() + yi) * n;
                errors.compare(
                    variable,
                    &format!("{name} member {member} year {year}"),
                    &got[t * n..(t + 1) * n],
                    &want.data[at..at + n],
                );
            }
        }
    }
    assert_eq!(seen.len(), 2 * EXPERIMENTS.len());
    // tolerance fair/rcmip-every-species: 1e-10 x2
    errors.assert_within(
        "fair 2.3.0, all 61 species, RCMIP experiments",
        &[("forcing", TOLERANCE), ("concentration", TOLERANCE)],
    );
}

/// Zero aerosol emissions are far outside what the calibration was made for: two
/// members warm by more than 20 K, which drives the factor on the methane
/// lifetime below zero and its concentration to NaN. Python FaIR 2.3.0 does the
/// same, in the same year, in every run of these members; the crate has to say so.
#[test]
fn members_that_lose_their_methane_lifetime_are_reported() {
    let ensemble = load_ensemble();
    let ch4 = ensemble.species().index("CH4").unwrap();
    let options = RunOptions {
        outputs: OutputSpec {
            concentration: vec![ch4],
            ..OutputSpec::climate()
        },
        ..RunOptions::default()
    };
    // member, and the first year without a number in Python's full run
    for (name, member, year) in [
        ("esm-bell-1000PgC", 92, 1949.0),
        ("esm-bell-1000PgC", 711, 2013.0),
        ("esm-pi-CO2pulse", 92, 2016.0),
    ] {
        let scenario = common::load_rcmip_scenario(&ensemble, name);
        let out = ensemble
            .run_members(&scenario, member..member + 1, &options)
            .unwrap();
        let first = out.concentration.iter().position(|c| c.is_nan()).unwrap();
        // tolerance fair/rcmip-lost-methane: 0
        assert_eq!(scenario.start_year() + first as f64, year, "{name}");
        assert_eq!(out.nonphysical_from, [year], "{name} member {member}");
        assert!(out.temperature.iter().all(|t| t.is_finite()));
    }
}
