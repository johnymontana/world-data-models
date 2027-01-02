//! Emissions that drive a run out of the model's domain: the numbers stay
//! those of Python FaIR, and the run says from which year they mean nothing.

mod common;

use common::{load_ensemble, load_scenario, Errors};
use wdm_fair::{Ensemble, Noise, OutputSpec, Outputs, Property, RunOptions, SpeciesKind};

const START_YEAR: usize = 1750;
const SCENARIOS: [&str; 8] = [
    "ssp119",
    "ssp126",
    "ssp245",
    "ssp370",
    "ssp434",
    "ssp460",
    "ssp534-over",
    "ssp585",
];

/// ssp245 with one species' emissions replaced from 2030 on.
fn edited(
    ensemble: &Ensemble,
    species: &str,
    value: f64,
    members: std::ops::Range<usize>,
) -> Outputs {
    let mut scenario = load_scenario(ensemble, "ssp245");
    let n = scenario.n_species();
    let s = ensemble.species().index(species).unwrap();
    for row in scenario
        .emissions_mut()
        .chunks_exact_mut(n)
        .skip(2030 - START_YEAR)
    {
        row[s] = value;
    }
    scenario.refresh();
    let watched = ["CO2", "CH4", species].map(|name| ensemble.species().index(name).unwrap());
    let options = RunOptions {
        outputs: OutputSpec {
            concentration: watched.to_vec(),
            ..OutputSpec::climate()
        },
        ..RunOptions::default()
    };
    ensemble.run_members(&scenario, members, &options).unwrap()
}

/// The first year one of the three watched concentrations is below zero.
fn first_negative(out: &Outputs, member: usize, k: usize) -> f64 {
    let per = out.n_timebounds * 3;
    out.concentration[member * per..(member + 1) * per]
        .as_chunks::<3>()
        .0
        .iter()
        .position(|c| c[k] < 0.0)
        .map_or(f64::INFINITY, |t| (START_YEAR + t) as f64)
}

/// Temperature in 2100 of member 420 from Python fair 2.3.0 run on the same
/// edited files (x86-64 Linux, glibc), and which concentration goes negative.
#[test]
fn runs_out_of_domain_match_python_and_are_flagged() {
    let ensemble = load_ensemble();
    let mut errors = Errors::default();
    for (species, value, python_t2100, k) in [
        ("CO2 FFI", -100.0, -2.8241289612589906, 0),
        ("CH4", -400.0, 1.8891225545219554, 1),
        ("N2O", -100.0, 0.2620080683758212, 2),
        // the forcing of a halogenated gas is linear and stays defined
        ("SF6", -100.0, 3.0196177773193686, 2),
        ("SF6", -1e5, -78.71954247985461, 2),
        ("CFC-12", -1e5, -47.85911097515085, 2),
        ("HFC-134a", -1000.0, 3.0125009885703027, 2),
    ] {
        let out = edited(&ensemble, species, value, 420..421);
        let t2100 = out.temperature[(2100 - START_YEAR) * out.n_layers];
        errors.compare("temperature", species, &[t2100], &[python_t2100]);
        let year = first_negative(&out, 0, k);
        assert!(year > 2030.0 && year.is_finite(), "{species}: {year}");
        if species == "N2O" {
            assert_eq!(year, 2058.0, "first negative N2O in Python FaIR 2.3.0");
        }
        assert_eq!(out.nonphysical_from, [year], "{species} {value}");
    }
    // Negative sulfur: the logarithm of the aerosol–cloud forcing is
    // undefined at once, while every concentration is still positive.
    let out = edited(&ensemble, "Sulfur", -1e7, 420..421);
    let t2100 = out.temperature[(2100 - START_YEAR) * out.n_layers];
    errors.compare("temperature", "Sulfur", &[t2100], &[31289.810514671757]);
    assert_eq!(out.nonphysical_from, [2031.0]);
    assert!(first_negative(&out, 0, 0) > 2031.0 && first_negative(&out, 0, 1) > 2031.0);

    // tolerance fair/out-of-domain: 1e-10
    errors.assert_within("out of domain, fair 2.3.0", &[("temperature", 1e-10)]);
}

/// The flag is per member: removing 40 Gt of fossil CO₂ a year exhausts the
/// atmosphere in some members and not in others.
#[test]
fn members_are_flagged_one_by_one() {
    let ensemble = load_ensemble();
    let out = edited(&ensemble, "CO2 FFI", -40.0, 0..ensemble.len());
    for member in 0..ensemble.len() {
        assert_eq!(
            out.nonphysical_from[member],
            first_negative(&out, member, 0)
        );
    }
    let flagged = out
        .nonphysical_from
        .iter()
        .filter(|y| y.is_finite())
        .count();
    assert_eq!(flagged, 175);
}

/// A halogenated gas whose lifetime responds to the climate is stepped with
/// each member rather than once for all, and is checked there.
#[test]
fn a_halogenated_gas_with_a_changing_lifetime_is_checked_too() {
    let mut ensemble = load_ensemble();
    let hfc = ensemble.species().index("HFC-134a").unwrap();
    ensemble.members_mut()[420]
        .overrides
        .push((Property::IirfTemperature, hfc, 0.1));
    let out = edited(&ensemble, "HFC-134a", -1000.0, 419..421);
    for member in 0..2 {
        assert_eq!(
            out.nonphysical_from[member],
            first_negative(&out, member, 2)
        );
        assert!(out.nonphysical_from[member].is_finite());
    }
}

/// Ending the emissions of every halogenated gas leaves traces below zero (a
/// few 1e-5 ppt), not a gas that is used up.
#[test]
fn ending_halogenated_emissions_is_within_the_domain() {
    let ensemble = load_ensemble();
    let species = ensemble.species();
    let gases: Vec<usize> = (0..species.len())
        .filter(|&s| species.kinds()[s].is_minor_greenhouse_gas())
        .collect();
    assert!(species.kinds()[gases[0]] == SpeciesKind::Cfc11 && gases.len() == 40);
    let options = RunOptions {
        outputs: OutputSpec {
            concentration: gases.clone(),
            ..OutputSpec::default()
        },
        ..RunOptions::default()
    };
    for from in [START_YEAR, 2030] {
        let mut scenario = load_scenario(&ensemble, "ssp245");
        let n = scenario.n_species();
        for row in scenario
            .emissions_mut()
            .chunks_exact_mut(n)
            .skip(from - START_YEAR)
        {
            gases.iter().for_each(|&s| row[s] = 0.0);
        }
        scenario.refresh();
        let out = ensemble.run_members(&scenario, 420..421, &options).unwrap();
        let least = out.concentration.iter().copied().fold(0.0, f64::min);
        assert!(least < 0.0 && least > -1e-4, "{from}: {least}");
        assert_eq!(out.nonphysical_from, [f64::INFINITY], "{from}");
    }
}

/// No member of any scenario in the pack leaves the domain, nor does internal
/// variability take one out of it in the scenario with the least CO₂.
#[test]
fn the_pack_is_within_the_domain() {
    let ensemble = load_ensemble();
    let members = common::pack_members();
    for name in SCENARIOS {
        let scenario = load_scenario(&ensemble, name);
        for noise in [Noise::Off, Noise::Seeded] {
            if matches!(noise, Noise::Seeded) && name != "ssp119" {
                continue;
            }
            let options = RunOptions {
                noise,
                ..RunOptions::default()
            };
            let out = ensemble.run(&scenario, &options).unwrap();
            assert_eq!(out.nonphysical_from, vec![f64::INFINITY; members], "{name}");
        }
    }
}
