//! Properties the latitude model must have whatever its parameters, and its
//! tipping points against the exact solution and published numbers.

use wdm_ebm::{insolation, Climate, LatitudeModel, Params, Start, SweepVariable};

fn model(params: Params) -> LatitudeModel {
    LatitudeModel::new(params, 180).unwrap()
}

#[test]
fn sunlight_adds_up_to_a_quarter_of_the_solar_constant() {
    for obliquity in [0.0, 10.0, 23.446, 60.0, 90.0] {
        let p = Params {
            obliquity,
            eccentricity: 0.0,
            ..Params::default()
        };
        for bands in [90, 180] {
            let m = LatitudeModel::new(p, bands).unwrap();
            let mean = m.mean(&m.insolation());
            let error = mean / (p.solar_constant / 4.0) - 1.0;
            assert!(
                error.abs() < 2e-5,
                "tilt {obliquity}, {bands} bands: {error:e}"
            );
        }
    }
    // Without a tilt the answer is (4/π) cos φ times the mean.
    for latitude in [0.0_f64, 30.0, 75.0] {
        let want = 4.0 / std::f64::consts::PI * latitude.to_radians().cos();
        let got = insolation::distribution(latitude.to_radians().sin(), 0.0);
        assert!((got - want).abs() < 1e-12);
    }
    // Past 54° of tilt the poles get more sun than the equator.
    let pole_over_equator = |tilt: f64| {
        insolation::distribution(1.0, tilt.to_radians())
            / insolation::distribution(0.0, tilt.to_radians())
    };
    assert!(pole_over_equator(53.0) < 1.0 && pole_over_equator(55.0) > 1.0);
}

#[test]
fn equilibrium_conserves_energy() {
    let m = model(Params::default());
    for start in [Start::Hot, Start::Today, Start::Snowball] {
        let s = m.equilibrium(start).unwrap();
        // Globally: absorbed equals emitted.
        let net = m.mean(&s.absorbed) - m.mean(&s.emitted);
        assert!(net.abs() < 1e-8, "{start:?}: {net:e} W m⁻²");
        // In each band: what the edges let out is what the band gains.
        let globe = 4.0 * std::f64::consts::PI * wdm_ebm::latitude::EARTH_RADIUS.powi(2) * 1e-15;
        for i in 0..m.bands() {
            let export = s.transport[i + 1] - s.transport[i];
            let gain = (s.absorbed[i] - s.emitted[i]) * m.area()[i] * globe;
            // cos φ Δφ stands for the band's area: off by Δφ²/24.
            assert!(
                (export - gain).abs() < 1e-4 * gain.abs() + 1e-9,
                "band {i}: {export} {gain}"
            );
        }
        // The hemispheres mirror each other.
        assert!((s.ice_line_north + s.ice_line_south).abs() < 1e-7);
        assert!(s.transport[m.bands() / 2].abs() < 1e-7);
    }
}

#[test]
fn heat_stored_in_time_is_the_imbalance() {
    let p = Params {
        co2: 560.0,
        ..Params::default()
    };
    let before = model(Params::default()).equilibrium(Start::Today).unwrap();
    let years = 1.0 / 365.0;
    let (_, h) = model(p)
        .transient(Start::Given(&before.temperature), years, 3650)
        .unwrap();
    // The first imbalance is the forcing itself: 5.35 ln 2 = 3.71 W m⁻².
    assert!((h.imbalance[0] - 5.35 * 2.0_f64.ln()).abs() < 1e-8);
    // A step takes sunlight from its start and emission from its end, so the
    // heat stored is known exactly: imbalance less the emission B ΔT gained.
    let gained: f64 = (0..3650)
        .map(|i| {
            let warming = h.global_mean[i + 1] - h.global_mean[i];
            (h.imbalance[i] - p.emission_slope * warming) * years
        })
        .sum();
    let capacity = p.water_depth * wdm_ebm::latitude::WATER_HEAT_CAPACITY
        / wdm_ebm::latitude::SECONDS_PER_YEAR;
    let stored = capacity * (h.global_mean.last().unwrap() - h.global_mean[0]);
    assert!(
        (gained / stored - 1.0).abs() < 1e-9,
        "{gained} against {stored}"
    );
}

/// Without a change of ice the response is the forcing over B. With today's
/// kind of ice cap the same doubling also melts the cap. The browser check
/// uses these numbers.
#[test]
fn doubling_co2() {
    let warming = |start: Start| {
        let before = model(Params::default()).equilibrium(start).unwrap();
        let p = Params {
            co2: 560.0,
            ..Params::default()
        };
        let after = model(p)
            .equilibrium(Start::Given(&before.temperature))
            .unwrap();
        (
            after.global_mean - before.global_mean,
            before.climate(),
            after.climate(),
        )
    };
    let plain = 5.35 * 2.0_f64.ln() / 2.0; // 1.854 K
    for (start, climate) in [
        (Start::Hot, Climate::IceFree),
        (Start::Snowball, Climate::Snowball),
    ] {
        let (dt, from, to) = warming(start);
        assert!((dt - plain).abs() < 1e-8);
        assert_eq!((from, to), (climate, climate));
    }
    let (dt, from, to) = warming(Start::Today);
    assert_eq!((from, to), (Climate::IceCaps, Climate::IceFree));
    assert!((dt - 2.841).abs() < 0.002, "{dt}");
    // A smaller step keeps the cap. Retreating ice still
    // adds much to the plain response: it about doubles it.
    let before = model(Params::default()).equilibrium(Start::Today).unwrap();
    let p = Params {
        co2: 290.0,
        ..Params::default()
    };
    let after = model(p)
        .equilibrium(Start::Given(&before.temperature))
        .unwrap();
    assert_eq!(after.climate(), Climate::IceCaps);
    let gain = (after.global_mean - before.global_mean) / (p.co2_forcing() / 2.0);
    println!("a small step of CO2 warms {gain:.2} times as much as without ice");
    assert!((gain - 1.994).abs() < 0.01, "{gain}");
}

#[test]
fn unlimited_steps_find_the_equilibrium_that_time_does() {
    for (solar_constant, start) in [
        (1365.2, Start::Today),
        (1300.0, Start::Today),
        (1230.0, Start::Today),
        (1845.0, Start::Snowball),
    ] {
        let m = model(Params {
            solar_constant,
            ..Params::default()
        });
        let direct = m.equilibrium(start).unwrap();
        let (slow, _) = m.transient(start, 0.02, 20_000).unwrap();
        assert!(
            (direct.global_mean - slow.global_mean).abs() < 1e-7,
            "{solar_constant}"
        );
        assert_eq!(direct.climate(), slow.climate());
    }
}

// ---- North's exact solution --------------------------------------------

/// Legendre polynomials P₀…Pₙ at x.
fn legendre(x: f64, n: usize) -> Vec<f64> {
    let mut p = vec![1.0, x];
    for k in 1..n {
        let k1 = k as f64;
        p.push(((2.0 * k1 + 1.0) * x * p[k] - k1 * p[k - 1]) / (k1 + 1.0));
    }
    p
}

/// The solar constant at which an ice edge at `sin φ = x` is an equilibrium,
/// for sunlight `1 + s₂ P₂` and a step in albedo. North (1975), and North,
/// Cahalan and Coakley (1981), section 3: in Legendre polynomials the
/// diffusion operator is −n(n+1)D, so
///
/// ```text
/// Tₙ = (Q Hₙ(x) − A δₙ₀) / (n(n+1)D + B),   Hₙ = (2n+1) ∫₀¹ s (1−α) Pₙ dx
/// ```
///
/// and `T(x) = T_f` gives Q. Modes 0 and 2 alone are the two-mode
/// approximation of those papers.
fn exact_solar_constant(x: f64, p: &Params, s2: f64, modes: usize) -> f64 {
    let p2 = |y: f64| 0.5 * (3.0 * y * y - 1.0);
    let cells = 2000;
    let mut h = vec![0.0; modes + 1];
    for (from, to, ice) in [(0.0, x, false), (x, 1.0, true)] {
        let width = (to - from) / cells as f64;
        for c in 0..cells {
            // Two-point Gauss quadrature.
            for offset in [0.5 - 0.5 / 3.0_f64.sqrt(), 0.5 + 0.5 / 3.0_f64.sqrt()] {
                let y = from + (c as f64 + offset) * width;
                let albedo = if ice {
                    p.albedo_ice
                } else {
                    p.albedo_ice_free(y)
                };
                let f = 0.5 * width * (1.0 + s2 * p2(y)) * (1.0 - albedo);
                for (h, pn) in h.iter_mut().zip(legendre(y, modes)) {
                    *h += f * pn;
                }
            }
        }
    }
    let at_edge = legendre(x, modes);
    let sum: f64 = (0..=modes)
        .step_by(2)
        .map(|n| {
            let n1 = n as f64;
            (2.0 * n1 + 1.0) * h[n] * at_edge[n]
                / (n1 * (n1 + 1.0) * p.diffusivity + p.emission_slope)
        })
        .sum();
    4.0 * (p.emission_at_zero / p.emission_slope + p.freezing) / sum
}

/// All four tipping points of the model against North's solution for the
/// same parameters. The ice edge lies within a band, so the error is second
/// order in the width of a band: the tolerance is 0.05 W m⁻² at 1° and a
/// quarter of that at 0.5°.
#[test]
fn tipping_points_match_norths_solution() {
    let p = Params {
        eccentricity: 0.0,
        ..Params::default()
    };
    let s2 = -0.48;
    let exact =
        |latitude: f64, modes| exact_solar_constant(latitude.to_radians().sin(), &p, s2, modes);
    let scan = |from: f64, to: f64, modes| -> Vec<f64> {
        (0..=60)
            .map(|k| exact(from + (to - from) * k as f64 / 60.0, modes))
            .collect()
    };
    let least = |v: Vec<f64>| v.into_iter().fold(f64::MAX, f64::min);
    let most = |v: Vec<f64>| v.into_iter().fold(f64::MIN, f64::max);
    let modes = 80;
    let want = [
        ("ice caps to snowball", least(scan(25.0, 40.0, modes))),
        ("snowball to ice-free", exact(0.0, modes)),
        ("ice-free to ice caps", exact(90.0, modes)),
        ("ice caps to ice-free", most(scan(74.0, 86.0, modes))),
    ];
    // tolerance ebm/tipping-points: 0.05, 0.0125
    for (bands, tolerance) in [(180, 0.05), (360, 0.0125)] {
        let m = LatitudeModel::new(p, bands).unwrap();
        // North's sunlight, averaged over each band: ∫P₂ = (x³ − x)/2.
        let integral = |x: f64| x + s2 * 0.5 * (x * x * x - x);
        let sunlight: Vec<f64> = m
            .edges()
            .windows(2)
            .map(|e| {
                let (a, b) = (e[0].to_radians().sin(), e[1].to_radians().sin());
                (integral(b) - integral(a)) / (b - a)
            })
            .collect();
        let m = m.with_sunlight(&sunlight).unwrap();
        let solar = SweepVariable::SolarConstant;
        let loops = m
            .sweep(solar, 1900.0, 1100.0, 41, Start::Hot)
            .unwrap()
            .tippings;
        let small = m
            .sweep(solar, 1340.0, 1400.0, 31, Start::Today)
            .unwrap()
            .tippings;
        let got = [loops[1].at, loops[2].at, loops[0].at, small[0].at];
        for ((name, want), got) in want.iter().zip(got) {
            println!("{bands} bands, {name}: {got:.3} against {want:.3} W m⁻²");
            assert!(
                (got - want).abs() < tolerance,
                "{name}: {got} against {want}"
            );
        }
    }
    // The two-mode approximation of the papers, for the record.
    println!(
        "two modes, ice caps to snowball: {:.1}",
        least(scan(20.0, 45.0, 2))
    );
    println!("two modes, snowball to ice-free: {:.1}", exact(0.0, 2));
}

/// The climlab documentation runs this loop with the same parameters
/// (<https://climlab.readthedocs.io/en/main/courseware/Snowball_Earth_in_the_EBM.html>,
/// read 2027-01-01). It reports a snowball at today's sunlight that is about
/// −33 °C at the equator, still a snowball at 1830 W m⁻² ("but just barely"),
/// and melted at 1845 W m⁻² with a global mean of 58.17 °C.
#[test]
fn hysteresis_loop_matches_published_numbers() {
    let m = model(Params::default());
    let sweep = m
        .sweep(SweepVariable::SolarConstant, 1900.0, 1100.0, 81, Start::Hot)
        .unwrap();
    let kinds: Vec<_> = sweep
        .tippings
        .iter()
        .map(|t| (t.leg, t.from, t.to))
        .collect();
    assert_eq!(
        kinds,
        [
            (0, Climate::IceFree, Climate::IceCaps),
            (0, Climate::IceCaps, Climate::Snowball),
            (1, Climate::Snowball, Climate::IceFree),
        ]
    );
    for t in &sweep.tippings {
        println!("{t:?}");
    }
    let [cap, freeze, melt] = sweep.tippings[..] else {
        unreachable!()
    };
    assert!(melt.at > 1830.0 && melt.at < 1845.0, "{}", melt.at);
    assert!(freeze.at < 1270.0 && freeze.at > 1200.0, "{}", freeze.at);
    // Each is a jump, and no cap is stable near the equator or the pole.
    assert!(freeze.mean_before - freeze.mean_after > 30.0);
    assert!(freeze.ice_line_before > 30.0 && freeze.ice_line_after == 0.0);
    assert!(melt.mean_after - melt.mean_before > 70.0);
    assert!(cap.ice_line_before == 90.0 && cap.ice_line_after < 75.0);

    let at = |solar_constant| {
        model(Params {
            solar_constant,
            ..Params::default()
        })
        .equilibrium(Start::Snowball)
        .unwrap()
    };
    assert_eq!(at(1830.0).climate(), Climate::Snowball);
    assert_eq!(at(1845.0).climate(), Climate::IceFree);
    // The example integrates ten years at 1845 and prints 58.1717 °C.
    // Here the 180-band equilibrium is 58.1760 °C. The existing 0.06 K
    // is an empirical regression margin for different grids, stopping
    // rules and the rounded target. It has no formal error derivation.
    // tolerance ebm/published-loop: 0.06
    assert!((at(1845.0).global_mean - 58.17).abs() < 0.06);
    let equator = at(1365.2).temperature[90];
    println!("snowball at today's sunlight: {equator:.1} °C at the equator");
    // tolerance ebm/published-loop: 2
    assert!((equator + 33.0).abs() < 2.0);

    // Between the tipping points the two legs differ, outside they agree.
    for (i, s) in sweep.values.iter().enumerate() {
        let gap = sweep.legs[0].global_mean[i] - sweep.legs[1].global_mean[i];
        if *s > melt.at || *s < freeze.at {
            assert!(gap.abs() < 1e-6, "{s}: {gap}");
        } else {
            assert!(gap > 30.0, "{s}: {gap}");
        }
    }
    // Starting frozen and walking the loop the other way finds the same points.
    let back = m
        .sweep(
            SweepVariable::SolarConstant,
            1100.0,
            1900.0,
            81,
            Start::Snowball,
        )
        .unwrap();
    let mut a: Vec<f64> = sweep.tippings.iter().map(|t| t.at).collect();
    let mut b: Vec<f64> = back.tippings.iter().map(|t| t.at).collect();
    a.sort_by(f64::total_cmp);
    b.sort_by(f64::total_cmp);
    assert!(
        a.iter().zip(&b).all(|(a, b)| (a - b).abs() < 0.01),
        "{a:?} {b:?}"
    );
}

/// A uniform forcing F and a change of sunlight are not the same thing, but
/// the CO2 loop must have the same three jumps, and melting a snowball with
/// CO2 alone takes the forcing that lifts the frozen equator to −10 °C.
#[test]
fn co2_sweep_has_the_same_loop() {
    let m = model(Params::default());
    let sweep = m
        .sweep(
            SweepVariable::Co2,
            280.0 * 2.0_f64.powi(14),
            280.0 / 64.0,
            81,
            Start::Hot,
        )
        .unwrap();
    for t in &sweep.tippings {
        println!("{t:?}, {:.2} doublings", (t.at / 280.0).log2());
    }
    assert_eq!(sweep.tippings.len(), 3);
    // In a snowball nothing but temperature responds: the forcing needed is
    // B times the gap between T_f and the warmest point of the ice.
    let snowball = m.equilibrium(Start::Snowball).unwrap();
    let gap = -10.0 - snowball.temperature[90];
    let forcing = 5.35 * (sweep.tippings[2].at / 280.0).ln();
    assert!(
        (forcing - 2.0 * gap).abs() < 1e-3,
        "{forcing} against {}",
        2.0 * gap
    );
}

/// Stronger transport smooths the climate; weaker transport lets the ice stay
/// at high latitudes, without the small-ice-cap jump being lost.
#[test]
fn transport_sets_the_contrast_between_equator_and_pole() {
    let contrast = |diffusivity| {
        let s = model(Params {
            diffusivity,
            ..Params::default()
        })
        .equilibrium(Start::Today)
        .unwrap();
        s.temperature[90] - s.temperature[179]
    };
    assert!(contrast(0.3) > contrast(0.555) && contrast(0.555) > contrast(1.0));
}

#[test]
fn refuses_what_it_cannot_solve() {
    let bad = |p: Params| LatitudeModel::new(p, 180).unwrap_err();
    let d = Params::default();
    assert!(bad(Params {
        albedo_ice: 0.2,
        ..d
    })
    .contains("ice must reflect"));
    assert!(bad(Params { co2: 0.0, ..d }).contains("CO2"));
    assert!(bad(Params {
        diffusivity: -1.0,
        ..d
    })
    .contains("diffusivity"));
    assert!(bad(Params {
        freezing: f64::NAN,
        ..d
    })
    .contains("finite"));
    assert!(bad(Params {
        albedo_ice: 1.2,
        ..d
    })
    .contains("between 0 and 1"));
    assert!(LatitudeModel::new(d, 91).unwrap_err().contains("even"));
    let m = model(d);
    assert!(m
        .equilibrium(Start::Given(&[1.0]))
        .unwrap_err()
        .contains("180"));
    assert!(m.transient(Start::Hot, 0.0, 1).is_err());
    assert!(m
        .sweep(SweepVariable::Co2, 1.0, 1.0, 5, Start::Hot)
        .is_err());
}
