//! The latitude model against climlab 0.9.2. How the reference was made, and
//! why each tolerance is what it is: `validation/ebm/README.md`.

mod common;

use common::{largest_difference, Golden};
use wdm_ebm::{insolation, IceEdge, LatitudeModel, Params, Start};

fn params(golden: &Golden, case: &str) -> Params {
    let &[s0, a, b, d, a0, a2, ai, tf] = golden.get(&format!("{case}/parameters")) else {
        panic!("eight parameters expected")
    };
    Params {
        solar_constant: s0,
        emission_at_zero: a,
        emission_slope: b,
        diffusivity: d,
        albedo_mean: a0,
        albedo_gradient: a2,
        albedo_ice: ai,
        freezing: tf,
        ..Params::default()
    }
}

/// The model with climlab's treatment of the ice edge and its sunlight.
fn like_climlab(golden: &Golden, case: &str) -> LatitudeModel {
    let p = params(golden, case);
    let sunlight = golden.get(&format!("{case}/insolation"));
    let mean = insolation::global_mean(p.solar_constant, p.eccentricity);
    let relative: Vec<f64> = sunlight.iter().map(|q| q / mean).collect();
    LatitudeModel::new(p, sunlight.len())
        .unwrap()
        .with_ice_edge(IceEdge::PerBand)
        .with_sunlight(&relative)
        .unwrap()
}

#[test]
fn default_orbit_is_climlabs() {
    let golden = Golden::load("climlab.txt");
    let p = Params::default();
    assert_eq!(golden.get("orbit")[..2], [p.eccentricity, p.obliquity]);
}

/// The closed form against climlab's daily insolation averaged over 36,000
/// times of the year. climlab finds the Sun's position with a series in the
/// eccentricity cut off after the third power: e⁴ is 9e-8 today and 6e-6 for
/// the tilted orbit, and that is the size of the difference allowed.
#[test]
fn insolation_matches_climlab() {
    let golden = Golden::load("climlab.txt");
    // tolerance ebm/insolation: 1e-6, 2e-5
    for (case, tolerance) in [("present", 1e-6), ("tilted", 2e-5)] {
        let &[eccentricity, obliquity] = golden.get(&format!("insolation/{case}/orbit")) else {
            panic!()
        };
        let want = golden.get(&format!("insolation/{case}/values"));
        for (i, want) in want.iter().enumerate() {
            let latitude = -89.0 + 2.0 * i as f64;
            let got = insolation::at_latitude(latitude, 1365.2, obliquity, eccentricity);
            assert!(
                (got / want - 1.0).abs() < tolerance,
                "{case} {latitude}°: {got} against {want}, {:e}",
                got / want - 1.0
            );
        }
    }
}

/// With the same bands, sunlight and ice edge the two codes solve the same
/// algebraic equations, so only climlab's stopping rule separates them: it
/// stops when a year changes nothing by more than 1e-10 K.
#[test]
fn equilibria_match_climlab() {
    let golden = Golden::load("climlab.txt");
    let cases = golden.cases("icelat");
    assert_eq!(cases.len(), 12);
    for case in cases {
        let get = |key: &str| golden.get(&format!("{case}/{key}"));
        let start = match get("start")[0] {
            t if t.is_nan() => continue, // the transient
            t if t > 0.0 => Start::Hot,
            _ => Start::Snowball,
        };
        let state = like_climlab(&golden, case).equilibrium(start).unwrap();
        let t = largest_difference(&state.temperature, get("temperature"));
        let transport = largest_difference(&state.transport, get("heat_transport"));
        println!("{case}: temperature {t:.1e} K, transport {transport:.1e} PW");
        // tolerance ebm/equilibria: 1e-8
        assert!(t < 1e-8, "{case}: temperature differs by {t:e} K");
        // tolerance ebm/equilibria: 1e-8
        assert!(
            transport < 1e-8,
            "{case}: transport differs by {transport:e} PW"
        );
        // tolerance ebm/equilibria: 1e-12
        assert!(largest_difference(&state.albedo, get("albedo")) < 1e-12);
        // tolerance ebm/equilibria: 1e-9
        assert!(largest_difference(&state.absorbed, get("asr")) < 1e-9);
        // tolerance ebm/equilibria: 1e-7
        assert!(largest_difference(&state.emitted, get("olr")) < 1e-7);
        // tolerance ebm/equilibria: 1e-8
        assert!((state.global_mean - get("global_mean")[0]).abs() < 1e-8);
        let ice_lines = [state.ice_line_south, state.ice_line_north];
        // tolerance ebm/equilibria: 1e-12
        assert!(
            largest_difference(&ice_lines, get("icelat")) < 1e-12,
            "{case}: {ice_lines:?}"
        );
    }
}

/// Two years from climlab's own start. climlab steps emission explicitly and
/// this model implicitly; both are first order in the step h, with opposite
/// errors of about |ΔT| (h/2τ)(t/τ) e^(−t/τ) each. With h = 1/1800 year, a
/// response time τ of 0.66 years and a change of up to 20 K that is under
/// 0.004 K in all.
#[test]
fn transient_matches_climlab() {
    let golden = Golden::load("climlab.txt");
    let case = "transient-1300";
    let model = like_climlab(&golden, case);
    let (state, history) = model.transient(Start::Today, 1.0 / 1800.0, 3600).unwrap();
    let t = largest_difference(
        &state.temperature,
        golden.get(&format!("{case}/temperature")),
    );
    println!("after two years: {t:.1e} K");
    // tolerance ebm/run-in-time: 0.004
    assert!(t < 4e-3, "{t}");
    for (k, want) in golden.get(&format!("{case}/means")).iter().enumerate() {
        let got = history.global_mean[(k + 1) * 450];
        // tolerance ebm/run-in-time: 0.004
        assert!(
            (got - want).abs() < 4e-3,
            "quarter {k}: {got} against {want}"
        );
    }
}

/// The model as the app uses it (its own sunlight, 180 bands) against climlab
/// where no ice edge is involved. climlab takes sunlight at the centres of
/// bands 2° wide and the model takes band means, which are lower by Δφ²/24 or
/// 5e-5 where the sunlight curves like cos φ: 0.01 W m⁻² absorbed, 0.006 K.
#[test]
fn default_numerics_agree_with_climlab_away_from_an_ice_edge() {
    let golden = Golden::load("climlab.txt");
    for (case, start) in [
        ("warm", Start::Hot),
        ("warm-doubled-co2", Start::Hot),
        ("frozen", Start::Snowball),
        ("frozen-1830", Start::Snowball),
        ("melted-1845", Start::Snowball),
    ] {
        let model = LatitudeModel::new(params(&golden, case), 180).unwrap();
        let got = model.equilibrium(start).unwrap().global_mean;
        let want = golden.get(&format!("{case}/global_mean"))[0];
        println!("{case}: {got:.4} against {want:.4} °C");
        // tolerance ebm/default-numerics: 0.006
        assert!((got - want).abs() < 0.006, "{case}: {got} against {want}");
    }
}
