//! Comparison with the Python reference on the committed golden subset.
//!
//! The golden files are written by `validation/fair/make_golden.py`; see the
//! README there. Every comparison asserts a maximum relative error,
//! `|a − b| / max(|a|, |b|)`, element by element.
//!
//! One allowance is made, and only on platforms whose `exp` does not return
//! what the reference's did (the golden set records a probe of it): there,
//! series that pass through zero are held to the same tolerance on their
//! error relative to the largest value in the series, because the relative
//! error of a value next to zero is unbounded for any rounding difference.
//! See [`assert_limits`].

mod common;

use common::{load_ensemble, load_scenario, repo, Errors, Golden};
use wdm_fair::{EnergyBalance, Noise, OutputSpec, Reference, RunOptions};

/// The tolerance the port is held to on every model output.
const TOLERANCE: f64 = 1e-10;

fn golden(series: &str) -> Golden {
    Golden::load(
        &repo()
            .join("validation/fair/golden")
            .join(format!("fair-{series}")),
    )
}

fn spec(ensemble: &wdm_fair::Ensemble) -> OutputSpec {
    let species = ensemble.species();
    let ghg: Vec<usize> = ["CO2", "CH4", "N2O"]
        .iter()
        .map(|n| species.index(n).unwrap())
        .collect();
    OutputSpec {
        stochastic_forcing: true,
        concentration: ghg.clone(),
        airborne_fraction: vec![ghg[0]],
        ..OutputSpec::climate()
    }
}

/// An output that is infinite or NaN where the reference has a number must
/// not pass as having no error.
#[test]
fn the_comparison_catches_non_finite_values() {
    for bad in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        for (got, want) in [(bad, 2.0), (2.0, bad), (bad, 0.0), (-bad, bad)] {
            if got.is_nan() && want.is_nan() {
                continue;
            }
            let mut errors = Errors::default();
            errors.compare("x", "", &[1.0, got], &[1.0, want]);
            let worst = &errors.worst["x"];
            assert_eq!(worst.relative, f64::INFINITY, "{got} against {want}");
            assert_eq!(worst.scaled, f64::INFINITY, "{got} against {want}");
        }
        let mut errors = Errors::default();
        errors.compare("x", "", &[bad], &[bad]);
        assert_eq!(errors.worst["x"].relative, 0.0);
    }
}

/// Deterministic runs: every member, scenario and year in the golden set.
fn deterministic(series: &str, reference: Reference) -> Errors {
    let golden = golden(series);
    let ensemble = load_ensemble();
    let options = RunOptions {
        reference,
        outputs: spec(&ensemble),
        ..RunOptions::default()
    };
    let mut errors = Errors::default();
    let temperature = golden.get("deterministic", "temperature");
    let tb = temperature.shape[2];
    for (si, scenario_name) in temperature.scenarios.iter().enumerate() {
        let scenario = load_scenario(&ensemble, scenario_name);
        assert_eq!(scenario.n_timebounds(), tb);
        for (mi, &member) in temperature.members.iter().enumerate() {
            let out = ensemble
                .run_members(&scenario, member..member + 1, &options)
                .unwrap();
            let context = format!("{scenario_name} member {member}");
            let at = si * temperature.members.len() + mi;
            let mut check = |name: &str, got: &[f64]| {
                let want = &golden.get("deterministic", name).data;
                let per = got.len();
                errors.compare(name, &context, got, &want[at * per..(at + 1) * per]);
            };
            check("temperature", &out.temperature);
            check("forcing_sum", &out.forcing_sum);
            check("concentration", &out.concentration);
            check("ocean_heat_content_change", &out.ocean_heat_content_change);
            check("toa_imbalance", &out.toa_imbalance);
            check("airborne_fraction_co2", &out.airborne_fraction);
        }
    }
    errors
}

// tolerance fair/fair-2.3: 1e-10 x6
const DETERMINISTIC_LIMITS: [(&str, f64); 6] = [
    ("temperature", TOLERANCE),
    ("forcing_sum", TOLERANCE),
    ("concentration", TOLERANCE),
    ("ocean_heat_content_change", TOLERANCE),
    ("toa_imbalance", TOLERANCE),
    ("airborne_fraction_co2", TOLERANCE),
];

/// Series that pass through zero.
const ZERO_CROSSING: [&str; 3] = ["forcing_sum", "toa_imbalance", "stochastic_forcing"];

/// Assert `limits` on the relative error of each variable.
///
/// Where the platform's `exp` is not the reference's, the variables in
/// [`ZERO_CROSSING`] are instead held to the same limit on their error
/// relative to the largest value of the series.
fn assert_limits(errors: &Errors, title: &str, golden: &Golden, limits: &[(&str, f64)]) {
    if exp_matches_reference(golden) {
        errors.assert_within(title, limits);
        return;
    }
    println!(
        "note: exp() on this platform differs from the one the reference was made \
         with; {ZERO_CROSSING:?} are compared relative to the largest value of each series"
    );
    let (scaled, strict): (Vec<_>, Vec<_>) = limits
        .iter()
        .partition(|(name, _)| ZERO_CROSSING.contains(name));
    errors.assert_within(title, &strict);
    errors.assert_scaled_within(title, &scaled);
}

#[test]
fn deterministic_runs_match_fair_2_3() {
    assert_limits(
        &deterministic("2.3", Reference::V2_3),
        "fair 2.3.0, deterministic",
        &golden("2.3"),
        &DETERMINISTIC_LIMITS,
    );
}

/// Whether this platform's `exp` returns what the reference's did.
///
/// FaIR 2.2 computes `1 − exp(−x)` with `x` near 1e-9 for CO₂'s permanent
/// box, which turns a difference in the last bit of `exp` into a relative
/// difference of 1e-7 in that box's uptake. Python FaIR 2.2.5 itself differs
/// by up to 2e-6 in temperature between two builds of NumPy on one machine
/// for this reason. The golden set therefore records what `exp` returned
/// when it was made.
fn exp_matches_reference(golden: &Golden) -> bool {
    let probe = &golden.get("", "exp_probe").data;
    probe
        .as_chunks::<2>()
        .0
        .iter()
        .all(|pair| pair[0].exp() == pair[1])
}

/// What FaIR 2.2 is held to where `exp` is not the reference's: about ten
/// times the difference FaIR 2.2.5 shows against itself.
const V2_2_FOREIGN_EXP_TOLERANCE: f64 = 5e-5;

fn v2_2_tolerance() -> f64 {
    if exp_matches_reference(&golden("2.2")) {
        // tolerance fair/fair-2.2: 1e-10
        // tolerance fair/stochastic-2.2: 1e-10
        TOLERANCE
    } else {
        println!(
            "note: exp() on this platform differs from the one the fair 2.2 reference \
             was made with; fair 2.2 results are compared to {V2_2_FOREIGN_EXP_TOLERANCE:e}"
        );
        // tolerance fair/fair-2.2: 5e-5
        // tolerance fair/stochastic-2.2: 5e-5
        V2_2_FOREIGN_EXP_TOLERANCE
    }
}

#[test]
fn deterministic_runs_match_fair_2_2() {
    let limit = v2_2_tolerance();
    let limits: Vec<(&str, f64)> = DETERMINISTIC_LIMITS
        .iter()
        .map(|(name, _)| (*name, limit))
        .collect();
    assert_limits(
        &deterministic("2.2", Reference::V2_2),
        "fair 2.2.5, deterministic",
        &golden("2.2"),
        &limits,
    );
}

/// Forcing and concentration of every species at twelve snapshot years.
#[test]
fn every_species_matches_fair_2_3() {
    let golden = golden("2.3");
    let ensemble = load_ensemble();
    let forcing = golden.get("deterministic", "snapshot_forcing");
    let concentration = golden.get("deterministic", "snapshot_concentration");
    let n = ensemble.species().len();
    assert_eq!(forcing.species, ensemble.species().names());
    let all: Vec<usize> = (0..n).collect();
    let options = RunOptions {
        outputs: OutputSpec {
            species_forcing: all.clone(),
            concentration: all,
            ..OutputSpec::default()
        },
        ..RunOptions::default()
    };
    let start = golden.index.get("start_year").unwrap().num() as usize;
    let mut errors = Errors::default();
    for (si, scenario_name) in forcing.scenarios.iter().enumerate() {
        let scenario = load_scenario(&ensemble, scenario_name);
        for (mi, &member) in forcing.members.iter().enumerate() {
            let out = ensemble
                .run_members(&scenario, member..member + 1, &options)
                .unwrap();
            for (yi, &year) in forcing.years.iter().enumerate() {
                let t = year - start;
                let at = ((si * forcing.members.len() + mi) * forcing.years.len() + yi) * n;
                let context = format!("{scenario_name} member {member} year {year}");
                errors.compare(
                    "species forcing",
                    &context,
                    &out.species_forcing[t * n..(t + 1) * n],
                    &forcing.data[at..at + n],
                );
                errors.compare(
                    "species concentration",
                    &context,
                    &out.concentration[t * n..(t + 1) * n],
                    &concentration.data[at..at + n],
                );
            }
        }
    }
    // tolerance fair/every-species: 1e-10 x2
    errors.assert_within(
        "fair 2.3.0, all 61 species",
        &[
            ("species forcing", TOLERANCE),
            ("species concentration", TOLERANCE),
        ],
    );
}

fn energy_balance(series: &str) {
    let golden = golden(series);
    let ensemble = load_ensemble();
    let mut errors = Errors::default();
    let matrices = golden.get("", "eb_matrix_d");
    for (i, &member) in matrices.members.iter().enumerate() {
        let climate = &ensemble.members()[member].climate;
        let ebm = EnergyBalance::new(climate).unwrap();
        let context = format!("member {member}");
        errors.compare(
            "eb_matrix_d",
            &context,
            ebm.matrix_d(),
            &matrices.data[i * 16..(i + 1) * 16],
        );
        let vector = golden.get("", "forcing_vector_d");
        errors.compare(
            "forcing_vector_d",
            &context,
            ebm.forcing_vector_d(),
            &vector.data[i * 4..(i + 1) * 4],
        );
        let (ecs, tcr) = ebm.sensitivity(climate);
        errors.compare(
            "ecs",
            &context,
            &[ecs],
            &golden.get("", "ecs").data[i..i + 1],
        );
        errors.compare(
            "tcr",
            &context,
            &[tcr],
            &golden.get("", "tcr").data[i..i + 1],
        );
        if let Some(covariance) = golden.find("", "noise_covariance") {
            // Compared relative to the largest element: the small ones are
            // differences of nearly equal numbers in both implementations.
            let got = ebm.noise_covariance(climate).unwrap();
            let want = &covariance.data[i * 16..(i + 1) * 16];
            let scale = want.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
            let scaled = |v: &[f64]| v.iter().map(|x| x / scale + 1.0).collect::<Vec<_>>();
            errors.compare("noise_covariance", &context, &scaled(&got), &scaled(want));
        }
    }
    // tolerance fair/energy-balance-2.2: 1e-10 x4
    // tolerance fair/energy-balance-2.3: 1e-10 x4
    let mut limits = vec![
        ("eb_matrix_d", TOLERANCE),
        ("forcing_vector_d", TOLERANCE),
        ("ecs", TOLERANCE),
        ("tcr", TOLERANCE),
    ];
    if golden.find("", "noise_covariance").is_some() {
        // tolerance fair/energy-balance-2.3: 1e-10
        limits.push(("noise_covariance", TOLERANCE));
    }
    errors.assert_within(&format!("fair {series}, energy balance model"), &limits);
}

#[test]
fn energy_balance_model_matches_fair_2_2() {
    energy_balance("2.2");
}

#[test]
fn energy_balance_model_matches_fair_2_3() {
    energy_balance("2.3");
}

/// A stochastic run fed the noise that FaIR drew.
fn stochastic(series: &str, reference: Reference, limit: f64) {
    let golden = golden(series);
    let ensemble = load_ensemble();
    let noise = golden.get("stochastic", "noise");
    let members = noise.members[0]..noise.members[noise.members.len() - 1] + 1;
    assert_eq!(
        members.len(),
        noise.members.len(),
        "stochastic members must be contiguous"
    );
    let scenario = load_scenario(&ensemble, &noise.scenarios[0]);
    let options = RunOptions {
        reference,
        noise: Noise::Provided(&noise.data),
        outputs: spec(&ensemble),
        ..RunOptions::default()
    };
    let out = ensemble.run_members(&scenario, members, &options).unwrap();
    let mut errors = Errors::default();
    let mut check = |name: &str, got: &[f64]| {
        errors.compare(
            name,
            "stochastic",
            got,
            &golden.get("stochastic", name).data,
        );
    };
    check("temperature", &out.temperature);
    check("forcing_sum", &out.forcing_sum);
    check("concentration", &out.concentration);
    check("ocean_heat_content_change", &out.ocean_heat_content_change);
    check("toa_imbalance", &out.toa_imbalance);
    check("airborne_fraction_co2", &out.airborne_fraction);
    check("stochastic_forcing", &out.stochastic_forcing);
    let mut limits: Vec<(&str, f64)> = DETERMINISTIC_LIMITS
        .iter()
        .map(|(name, _)| (*name, limit))
        .collect();
    limits.push(("stochastic_forcing", limit));
    assert_limits(
        &errors,
        &format!("fair {series}, stochastic with the reference's noise"),
        &golden,
        &limits,
    );
}

#[test]
fn stochastic_run_with_reference_noise_matches_fair_2_3() {
    // tolerance fair/stochastic-2.3: 1e-10
    stochastic("2.3", Reference::V2_3, TOLERANCE);
}

#[test]
fn stochastic_run_with_reference_noise_matches_fair_2_2() {
    stochastic("2.2", Reference::V2_2, v2_2_tolerance());
}

/// The crate's own noise: repeatable, and with the spread the model implies.
#[test]
fn seeded_noise_is_repeatable_and_has_the_right_spread() {
    let ensemble = load_ensemble();
    let scenario = load_scenario(&ensemble, "ssp245");
    let outputs = OutputSpec {
        temperature: true,
        ..OutputSpec::default()
    };
    let seeded = RunOptions {
        noise: Noise::Seeded,
        outputs: outputs.clone(),
        ..RunOptions::default()
    };
    let forced = RunOptions {
        outputs,
        ..RunOptions::default()
    };
    let members = 0..40;
    let a = ensemble
        .run_members(&scenario, members.clone(), &seeded)
        .unwrap();
    let b = ensemble
        .run_members(&scenario, members.clone(), &seeded)
        .unwrap();
    assert_eq!(a.temperature, b.temperature);
    // a member run alone sees the same noise as in a batch
    let alone = ensemble.run_members(&scenario, 7..8, &seeded).unwrap();
    let block = a.n_timebounds * a.n_layers;
    assert_eq!(alone.temperature, &a.temperature[7 * block..8 * block]);

    // Internal variability of annual surface temperature: a standard
    // deviation of roughly 0.1 to 0.2 K around the forced response.
    let f = ensemble.run_members(&scenario, members, &forced).unwrap();
    let (mut sum, mut sum2, mut count) = (0.0, 0.0, 0.0);
    for i in (0..a.temperature.len()).step_by(a.n_layers) {
        let d = a.temperature[i] - f.temperature[i];
        sum += d;
        sum2 += d * d;
        count += 1.0;
    }
    let (mean, sd) = (sum / count, (sum2 / count).sqrt());
    println!("seeded noise: mean {mean:.4} K, standard deviation {sd:.4} K");
    assert!(mean.abs() < 0.02, "mean {mean}");
    assert!((0.08..0.30).contains(&sd), "standard deviation {sd}");
}
