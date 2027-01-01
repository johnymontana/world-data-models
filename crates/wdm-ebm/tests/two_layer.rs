//! The two-layer model against its closed-form solutions, an independent
//! integrator, and FaIR.

mod common;

use common::{largest_difference, validation, Golden};
use wdm_ebm::TwoLayer;

/// Geoffroy et al. (2013a), the general parameters and the step solution,
/// in their standard form and apart from the crate's own algebra (ε = 1):
/// `b`, `b*` and `δ`, then `φ`, `τ` and `a` of the two modes.
struct Geoffroy {
    tau: [f64; 2],
    phi: [f64; 2],
    a: [f64; 2],
}

impl Geoffroy {
    fn new(p: &TwoLayer) -> Self {
        let (c, c0, l, g) = (p.surface_capacity, p.deep_capacity, p.feedback, p.exchange);
        let b = (l + g) / c + g / c0;
        let b_star = (l + g) / c - g / c0;
        let root = (b * b - 4.0 * l * g / (c * c0)).sqrt();
        let tau = [-1.0, 1.0].map(|s| c * c0 / (2.0 * l * g) * (b + s * root));
        let phi = [-1.0, 1.0].map(|s| c / (2.0 * g) * (b_star + s * root));
        let scale = l / (c * (phi[1] - phi[0]));
        Geoffroy {
            tau,
            phi,
            a: [phi[1] * tau[0] * scale, -phi[0] * tau[1] * scale],
        }
    }
}

#[test]
fn step_forcing_matches_the_closed_form() {
    let p = TwoLayer::default();
    let g = Geoffroy::new(&p);
    let forcing = 3.45;
    for h in [0.1, 1.0, 10.0] {
        let run = p.run(&vec![forcing; 400], h).unwrap();
        for i in 0..400 {
            let t = i as f64 * h;
            let part = |k: usize| g.a[k] * (-t / g.tau[k]).exp();
            let surface = forcing / p.feedback * (1.0 - part(0) - part(1));
            let deep = forcing / p.feedback * (1.0 - g.phi[0] * part(0) - g.phi[1] * part(1));
            // tolerance ebm/step-solution: 1e-12
            assert!(
                (run.surface[i] - surface).abs() < 1e-12,
                "{t}: {}",
                run.surface[i] - surface
            );
            // tolerance ebm/step-solution: 1e-12
            assert!(
                (run.deep[i] - deep).abs() < 1e-12,
                "{t}: {}",
                run.deep[i] - deep
            );
            assert!((run.fast[i] + run.slow[i] - run.surface[i]).abs() < 1e-14);
        }
    }
    let m = p.modes();
    for (got, want) in [
        (m.fast_time, g.tau[0]),
        (m.slow_time, g.tau[1]),
        (m.fast_share, g.a[0]),
        (m.slow_share, g.a[1]),
    ] {
        // tolerance ebm/step-solution: 1e-12
        assert!((got / want - 1.0).abs() < 1e-12, "{got} against {want}");
    }
    println!("{m:?}");
    assert!((m.fast_share + m.slow_share - 1.0).abs() < 1e-14);
}

/// SciPy's DOP853 at a relative tolerance of 1e-13 for a step, a ramp that
/// stops and a forcing with jumps, each with and without efficacy.
#[test]
fn matches_an_independent_integrator() {
    let golden = Golden::load("two_layer.txt");
    let cases = golden.cases("forcing");
    assert_eq!(cases.len(), 6);
    for case in cases {
        let get = |key: &str| golden.get(&format!("{case}/{key}"));
        let &[surface_capacity, deep_capacity, feedback, exchange, efficacy] = get("parameters")
        else {
            panic!()
        };
        let p = TwoLayer {
            surface_capacity,
            deep_capacity,
            feedback,
            exchange,
            efficacy,
        };
        let run = p.run(get("forcing"), 1.0).unwrap();
        for (name, got) in [
            ("surface", &run.surface),
            ("deep", &run.deep),
            ("imbalance", &run.imbalance),
        ] {
            let worst = largest_difference(got, get(name));
            println!("{case} {name}: {worst:.1e}");
            // tolerance ebm/integrator: 1e-10
            assert!(worst < 1e-10, "{case} {name}: {worst:e}");
        }
    }
}

#[test]
fn tcr_and_ecs_are_what_the_runs_show() {
    for efficacy in [1.0, 1.28] {
        let p = TwoLayer {
            efficacy,
            ..TwoLayer::default()
        };
        let doubling = 3.93;
        let ramp: Vec<f64> = (0..=70).map(|y| doubling * y as f64 / 70.0).collect();
        let at_doubling = p.run(&ramp, 1.0).unwrap().surface[70];
        assert!((p.tcr(doubling) - at_doubling).abs() < 1e-12);
        let end = p.run(&[doubling; 2], 1e5).unwrap();
        assert!((p.ecs(doubling) - end.surface[1]).abs() < 1e-9);
        assert!(end.imbalance[1].abs() < 1e-9);
        println!(
            "efficacy {efficacy}: ECS {:.2}, TCR {:.2}",
            p.ecs(doubling),
            p.tcr(doubling)
        );
    }
}

/// The default parameters with the forcing of a doubling they were fitted
/// with, half of 6.9 W m⁻², and with the one of IPCC AR6. The CMIP5 mean is the
/// first pair; the second is 14% higher because 3.93 / 3.45 is 1.14.
#[test]
fn the_forcing_of_a_doubling_sets_ecs_and_tcr() {
    let p = TwoLayer::default();
    for (doubling, ecs, tcr) in [(6.9 / 2.0, 3.053, 1.878), (3.93, 3.478, 2.139)] {
        assert!((p.ecs(doubling) - ecs).abs() < 5e-4, "{}", p.ecs(doubling));
        assert!((p.tcr(doubling) - tcr).abs() < 5e-4, "{}", p.tcr(doubling));
    }
}

/// What enters at the top is what the two layers store.
#[test]
fn conserves_energy() {
    let p = TwoLayer {
        efficacy: 1.28,
        ..TwoLayer::default()
    };
    let forcing: Vec<f64> = (0..3000)
        .map(|i| (i as f64 * 0.01).sin() + 0.02 * i as f64 * 0.1)
        .collect();
    let run = p.run(&forcing, 0.1).unwrap();
    let entered: f64 = run.imbalance.windows(2).map(|w| 0.05 * (w[0] + w[1])).sum();
    let stored = p.surface_capacity * run.surface[2999] + p.deep_capacity * run.deep[2999];
    assert!(
        (entered / stored - 1.0).abs() < 1e-5,
        "{entered} against {stored}"
    );
}

#[test]
fn refuses_bad_input() {
    let p = TwoLayer::default();
    assert!(TwoLayer { feedback: 0.0, ..p }
        .run(&[1.0], 1.0)
        .unwrap_err()
        .contains("feedback"));
    assert!(p.run(&[f64::NAN], 1.0).unwrap_err().contains("finite"));
    assert!(p.run(&[1.0], 0.0).is_err());
    assert!(p.run(&[], 1.0).unwrap().surface.is_empty());
}

// ---- against FaIR --------------------------------------------------------

/// Median over the golden members, `[scenario][year]`, of one of FaIR's outputs.
fn fair_median(name: &str, layers: usize) -> Vec<Vec<f64>> {
    let dir = validation("fair/golden/fair-2.3");
    let index = std::fs::read_to_string(dir.join("index.json")).unwrap();
    // The first entry of that name is the deterministic run.
    let entry = index
        .split("\"name\": ")
        .find(|e| e.starts_with(&format!("\"{name}\"")))
        .unwrap();
    assert!(entry.contains("\"file\": \"deterministic.bin\""));
    let offset: usize = entry
        .split("\"offset\": ")
        .nth(1)
        .unwrap()
        .split(',')
        .next()
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let bytes = std::fs::read(dir.join("deterministic.bin")).unwrap();
    let value = |i: usize| f64::from_le_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap());
    let (members, years) = (6, 551);
    (0..3)
        .map(|s| {
            (0..years)
                .map(|y| {
                    let mut v: Vec<f64> = (0..members)
                        .map(|m| value(offset + ((s * members + m) * years + y) * layers))
                        .collect();
                    v.sort_by(f64::total_cmp);
                    0.5 * (v[2] + v[3])
                })
                .collect()
        })
        .collect()
}

/// Mean over years, where a year is the average of its two ends.
fn period(series: &[f64], from: usize, to: usize) -> f64 {
    (from..=to)
        .map(|y| 0.5 * (series[y - 1750] + series[y - 1749]))
        .sum::<f64>()
        / (to - from + 1) as f64
}

/// The forcing of FaIR's golden runs, median over the six members, drives the
/// two-layer model with the CMIP5 mean parameters as published. Nothing is
/// fitted to FaIR, so the two should differ, by this much:
///
/// * per watt of forcing the CMIP5 mean model warms more: 0.545 K at the end
///   of a 70-year ramp and 1/λ = 0.885 K in the end, against medians of 0.502
///   and 0.820 K for the six FaIR members. That is 8% either way;
/// * FaIR has three layers with their own lags and an efficacy, and a median
///   of temperatures is not the temperature of a median. Taken as the same
///   size again, this gives 16%, and the test allows 20%.
#[test]
fn fair_forcing_gives_warming_near_fairs() {
    let forcing = fair_median("forcing_sum", 1);
    let warming = fair_median("temperature", 3);
    let model = TwoLayer::default();
    for (s, scenario) in ["ssp119", "ssp245", "ssp585"].iter().enumerate() {
        let run = model.run(&forcing[s], 1.0).unwrap();
        for (from, to) in [(2011, 2020), (2081, 2100), (2281, 2299)] {
            let change = |t: &[f64]| period(t, from, to) - period(t, 1850, 1900);
            let (mine, fair) = (change(&run.surface), change(&warming[s]));
            let ratio = mine / fair;
            println!(
                "{scenario} {from}-{to}: two-layer {mine:.2}, FaIR {fair:.2}, ratio {ratio:.3}"
            );
            // tolerance ebm/fair-forcing: 0.2
            assert!(
                (ratio - 1.0).abs() < 0.2,
                "{scenario} {from}-{to}: {mine} against {fair}"
            );
        }
    }
}
