//! Whole-ensemble checks: projected warming against the IPCC AR6 assessed
//! ranges, and (ignored by default, because the reference is 300 MB and is
//! not committed) every member, scenario and year against Python FaIR.

mod common;

use common::{load_ensemble, load_scenario, Errors, Golden, Json};
use wdm_fair::{Ensemble, OutputSpec, Reference, RunOptions};

const START_YEAR: usize = 1750;

/// Mean over the years `first..=last` of mid-year surface temperature for
/// each member, as in fair-calibrate: the timebounds from `first` to
/// `last + 1`, with half weight on the two ends.
fn period_mean(
    temperature: &[f64],
    n_timebounds: usize,
    n_layers: usize,
    first: usize,
    last: usize,
) -> Vec<f64> {
    let (a, b) = (first - START_YEAR, last - START_YEAR + 1);
    temperature
        .chunks_exact(n_timebounds * n_layers)
        .map(|member| {
            let (mut sum, mut weights) = (0.0, 0.0);
            for t in a..=b {
                let weight = if t == a || t == b { 0.5 } else { 1.0 };
                sum += weight * member[t * n_layers];
                weights += weight;
            }
            sum / weights
        })
        .collect()
}

/// A percentile with linear interpolation between order statistics, as
/// `numpy.percentile` computes it by default.
fn percentile(values: &[f64], p: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let h = (sorted.len() - 1) as f64 * p / 100.0;
    let lo = h.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    sorted[lo] + (h - lo as f64) * (sorted[hi] - sorted[lo])
}

/// 5th, 50th and 95th percentile of warming in a period relative to a baseline period.
fn warming(
    ensemble: &Ensemble,
    scenario: &str,
    reference: Reference,
    period: (usize, usize),
    baseline: (usize, usize),
) -> [f64; 3] {
    let scenario = load_scenario(ensemble, scenario);
    let options = RunOptions {
        reference,
        outputs: OutputSpec {
            temperature: true,
            ..OutputSpec::default()
        },
        ..RunOptions::default()
    };
    let out = ensemble.run(&scenario, &options).unwrap();
    let mean = |(first, last)| {
        period_mean(
            &out.temperature,
            out.n_timebounds,
            out.n_layers,
            first,
            last,
        )
    };
    let (p, b) = (mean(period), mean(baseline));
    let anomaly: Vec<f64> = p.iter().zip(&b).map(|(p, b)| p - b).collect();
    [
        percentile(&anomaly, 5.0),
        percentile(&anomaly, 50.0),
        percentile(&anomaly, 95.0),
    ]
}

/// IPCC AR6 WG1, Summary for Policymakers, Table SPM.1: change in global
/// surface temperature in 2081–2100 relative to 1850–1900, best estimate
/// and very likely (5–95 %) range, K.
const AR6_2081_2100: [(&str, f64, f64, f64); 5] = [
    ("ssp119", 1.4, 1.0, 1.8),
    ("ssp126", 1.8, 1.3, 2.4),
    ("ssp245", 2.7, 2.1, 3.5),
    ("ssp370", 3.6, 2.8, 4.6),
    ("ssp585", 4.4, 3.3, 5.7),
];

/// The ensemble's end-of-century warming is consistent with the AR6
/// assessment.
///
/// "Consistent" is deliberately loose. The calibration in the scenario pack
/// (fair-calibrate 1.4.1) is not the one behind AR6: it is constrained to
/// observations up to 2022 and run with emissions re-harmonised to 2022, and
/// AR6's ranges combine several lines of evidence. The test asserts that the
/// ensemble median lies inside AR6's very likely range and within 0.6 K of
/// its best estimate, and that the ensemble's 5–95 % range overlaps AR6's by
/// at least half of the narrower of the two.
#[test]
fn end_of_century_warming_is_consistent_with_ar6() {
    let ensemble = load_ensemble();
    assert_eq!(ensemble.len(), common::pack_members());
    println!("warming 2081-2100 relative to 1850-1900, K: median [5%, 95%]");
    println!("scenario    this ensemble          AR6 assessed");
    for (scenario, best, low, high) in AR6_2081_2100 {
        let [p05, p50, p95] = warming(
            &ensemble,
            scenario,
            Reference::default(),
            (2081, 2100),
            (1850, 1900),
        );
        println!(
            "{scenario:<10}  {p50:.2} [{p05:.2}, {p95:.2}]      {best:.1} [{low:.1}, {high:.1}]"
        );
        assert!(
            p50 > low && p50 < high,
            "{scenario}: median {p50:.2} outside AR6 range [{low}, {high}]"
        );
        // tolerance fair/ar6-warming: 0.6
        assert!(
            (p50 - best).abs() < 0.6,
            "{scenario}: median {p50:.2} far from AR6 best estimate {best}"
        );
        let overlap = p95.min(high) - p05.max(low);
        assert!(
            overlap > 0.5 * (p95 - p05).min(high - low),
            "{scenario}: ranges barely overlap"
        );
    }
    // AR6 WGI, Cross-Chapter Box 2.3, Table 1, GSAT column.
    // 1995–2014 was 0.85 [0.67, 0.98] K above 1850–1900.
    let [p05, p50, p95] = warming(
        &ensemble,
        "ssp245",
        Reference::default(),
        (1995, 2014),
        (1850, 1900),
    );
    println!("1995-2014   {p50:.2} [{p05:.2}, {p95:.2}]      0.85 [0.67, 0.98]");
    // The 0.1 K check keeps the median inside the narrower side of
    // the assessed range (0.13 K above, 0.18 K below). It is a check
    // of this calibration, not an uncertainty estimate or solver error.
    // tolerance fair/ar6-warming: 0.1
    assert!((p50 - 0.85).abs() < 0.1 && p05 > 0.55 && p95 < 1.1);
}

/// Every member, scenario and year against a full reference dump.
///
/// The tolerance is 1e-10 on the relative error of every value, with no
/// allowance for a different math library: run it where the reference was
/// made (Linux with glibc, a processor with AVX-512). Make the dump with `make_golden.py --full DIR` (see
/// `validation/fair/README.md`; with `--rcmip` for the RCMIP experiments) and run
///
/// ```text
/// WDM_FAIR_FULL_REFERENCE=DIR cargo test -p wdm-fair --release --test ensemble -- --ignored --nocapture
/// ```
#[test]
#[ignore = "needs a full reference dump; set WDM_FAIR_FULL_REFERENCE"]
fn full_ensemble_matches_reference() {
    let dir = std::env::var("WDM_FAIR_FULL_REFERENCE")
        .expect("set WDM_FAIR_FULL_REFERENCE to a dump directory");
    let golden = Golden::load(std::path::Path::new(&dir));
    let version = golden.fair_version();
    let reference = if version.starts_with("2.2.") {
        Reference::V2_2
    } else {
        Reference::V2_3
    };
    let ensemble = load_ensemble();
    let species = ensemble.species();
    let ghg: Vec<usize> = ["CO2", "CH4", "N2O"]
        .iter()
        .map(|n| species.index(n).unwrap())
        .collect();
    let options = RunOptions {
        reference,
        outputs: OutputSpec {
            concentration: ghg.clone(),
            airborne_fraction: vec![ghg[0]],
            ..OutputSpec::climate()
        },
        ..RunOptions::default()
    };
    let mut errors = Errors::default();
    let mut scenarios = Vec::new();
    let mut compared = 0usize;
    for array in golden.arrays.iter().filter(|a| a.name == "temperature") {
        let name = &array.scenarios[0];
        scenarios.push(name.clone());
        assert_eq!(array.shape[1], ensemble.len());
        let scenario = golden.load_scenario(&ensemble, name);
        let out = ensemble.run(&scenario, &options).unwrap();
        let mut check = |variable: &str, got: &[f64]| {
            let want = golden
                .arrays
                .iter()
                .find(|a| a.name == variable && &a.scenarios[0] == name)
                .unwrap_or_else(|| panic!("no {variable} for {name}"));
            errors.compare(variable, name, got, &want.data);
            compared += got.len();
        };
        check("temperature", &out.temperature);
        check("forcing_sum", &out.forcing_sum);
        check("concentration", &out.concentration);
        check("ocean_heat_content_change", &out.ocean_heat_content_change);
        check("toa_imbalance", &out.toa_imbalance);
        check("airborne_fraction_co2", &out.airborne_fraction);
    }
    println!(
        "{} members x {} scenarios ({}), {compared} values compared",
        ensemble.len(),
        scenarios.len(),
        scenarios.join(", ")
    );

    // warming percentiles against the ones NumPy computed
    if let Some(summary) = golden
        .index
        .get("warming_summary")
        .and_then(|s| s.get("deterministic"))
    {
        for name in &scenarios {
            let entry = summary.get(name).unwrap().get("2081-2100").unwrap();
            let want: Vec<f64> = entry
                .get("rel_1850_1900_p05_p50_p95")
                .unwrap()
                .array()
                .iter()
                .map(Json::num)
                .collect();
            let got = warming(&ensemble, name, reference, (2081, 2100), (1850, 1900));
            errors.compare("warming percentiles", name, &got, &want);
        }
    }
    // tolerance fair/full-ensemble: 1e-10
    let limit = 1e-10;
    let mut limits: Vec<(&str, f64)> = [
        "temperature",
        "forcing_sum",
        "concentration",
        "ocean_heat_content_change",
        "toa_imbalance",
        "airborne_fraction_co2",
    ]
    .iter()
    .map(|name| (*name, limit))
    .collect();
    if errors.worst.contains_key("warming percentiles") {
        limits.push(("warming percentiles", limit));
    }
    errors.assert_within(&format!("fair {version}, full ensemble"), &limits);
}

/// Airborne emissions and concentration are two views of the same gas
/// boxes: the concentration above its initial value is the airborne mass
/// times a constant. This holds for gases stepped per member (CO₂) and for
/// those stepped once for the whole ensemble (the halogenated gases).
#[test]
fn airborne_emissions_track_concentrations() {
    let ensemble = load_ensemble();
    let scenario = load_scenario(&ensemble, "ssp245");
    let species: Vec<usize> = ["CO2", "CFC-11", "HFC-134a", "SF6"]
        .iter()
        .map(|name| ensemble.species().index(name).unwrap())
        .collect();
    let n = species.len();
    let options = RunOptions {
        outputs: OutputSpec {
            concentration: species.clone(),
            airborne_emissions: species.clone(),
            airborne_fraction: species,
            ..OutputSpec::default()
        },
        ..RunOptions::default()
    };
    let out = ensemble.run_members(&scenario, 100..103, &options).unwrap();
    let cumulative = scenario.cumulative_emissions();
    let n_species = ensemble.species().len();
    for member in 0..3 {
        let at = |t: usize, k: usize| (member * out.n_timebounds + t) * n + k;
        for k in 0..n {
            let last = out.n_timebounds - 1;
            let initial = out.concentration[at(0, k)];
            let per_mass =
                (out.concentration[at(last, k)] - initial) / out.airborne_emissions[at(last, k)];
            assert!(per_mass.is_finite() && per_mass > 0.0);
            for t in 1..out.n_timebounds {
                let airborne = out.airborne_emissions[at(t, k)];
                let expected = initial + per_mass * airborne;
                let got = out.concentration[at(t, k)];
                assert!(
                    (got - expected).abs() <= 1e-9 * got.abs(),
                    "species {k}, timebound {t}: {got} against {expected}"
                );
                let species_index = options.outputs.airborne_fraction[k];
                let emitted = cumulative[t * n_species + species_index];
                let fraction = out.airborne_fraction[at(t, k)];
                assert!(fraction == airborne / emitted || (fraction.is_nan() && emitted == 0.0));
            }
        }
    }
}
