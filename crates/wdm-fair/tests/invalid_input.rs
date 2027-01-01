//! Input that is missing, repeated or out of order is refused, not run with
//! a silent default. Each case starts from the scenario pack's own files and
//! breaks one thing.
//!
//! What Python FaIR 2.3.0 does with the same files, set up as in
//! `validation/fair/make_golden.py`, is noted where it differs.

mod common;

use common::{load_ensemble, load_scenario, pack_text};
use wdm_fair::{Ensemble, Error, OutputSpec, RunOptions, Scenario, SpeciesTable};

const CALIBRATION: &str = "calibrated_constrained_parameters.csv";
const FORCING: &str = "forcing_solar_volcanic.csv";
const HISTORY: &str = "emissions_historical.csv";
const FUTURE: &str = "emissions_ssp245.csv";

/// A table as cells. The pack's files have no quoted fields.
fn cells(text: &str) -> Vec<Vec<String>> {
    text.lines()
        .map(|line| line.split(',').map(str::to_string).collect())
        .collect()
}

fn text(cells: &[Vec<String>]) -> String {
    cells
        .iter()
        .map(|row| row.join(",") + "\n")
        .collect::<String>()
}

fn column(table: &[Vec<String>], name: &str) -> usize {
    table[0].iter().position(|h| h == name).unwrap()
}

fn species() -> SpeciesTable {
    SpeciesTable::from_csv(&pack_text("species_configs_properties.csv")).unwrap()
}

/// The header and first three members of the calibration, after an edit.
fn calibration(edit: impl FnOnce(&mut Vec<Vec<String>>)) -> Result<Ensemble, Error> {
    let mut table = cells(&pack_text(CALIBRATION));
    table.truncate(4);
    edit(&mut table);
    Ensemble::from_fair_calibrate_csv(species(), &text(&table))
}

fn message<T>(result: Result<T, Error>, case: &str) -> String {
    match result {
        Ok(_) => panic!("{case}: accepted"),
        Err(e) => e.to_string(),
    }
}

#[test]
fn every_calibration_column_is_required() {
    assert_eq!(calibration(|_| {}).unwrap().len(), 3);
    let header = cells(&pack_text(CALIBRATION))[0].clone();
    for (c, name) in header.iter().enumerate().skip(1) {
        let e = message(
            calibration(|t| t.iter_mut().for_each(|row| drop(row.remove(c)))),
            name,
        );
        // a layer that is missing is reported by its prefix
        let prefix = name.trim_end_matches(|c: char| c.is_ascii_digit());
        assert!(e.contains(name) || e.contains(prefix), "{name}: {e}");
    }
}

/// Python FaIR accepts some of these (an empty `fscale_CO2` removes the
/// forcing of CO₂ and gives 0.76 K instead of 3.10 K in 2100).
#[test]
fn a_calibration_cell_without_a_finite_value_is_refused() {
    let header = cells(&pack_text(CALIBRATION))[0].clone();
    for (c, name) in header.iter().enumerate().skip(1) {
        for bad in ["", "nan", "inf"] {
            let e = message(calibration(|t| t[2][c] = bad.into()), name);
            assert!(e.contains(name), "{name}={bad:?}: {e}");
        }
    }
}

#[test]
fn a_seed_must_be_a_whole_number() {
    for bad in ["-5", "1.7", "1e300"] {
        let e = message(
            calibration(|t| {
                let c = column(t, "seed");
                t[1][c] = bad.into();
            }),
            bad,
        );
        assert!(e.contains("seed"), "{e}");
    }
}

/// The layer number in a header used to size an allocation directly.
#[test]
fn layer_columns_are_numbered_without_gaps() {
    for (old, new) in [
        ("clim_c3", "clim_c4"),
        ("clim_c3", "clim_c400000000"),
        ("clim_c3", "clim_c02"),
        ("clim_kappa3", "clim_kappa4"),
    ] {
        let e = message(
            calibration(|t| {
                let c = column(t, old);
                t[0][c] = new.into();
            }),
            new,
        );
        assert!(e.contains("without gaps"), "{new}: {e}");
    }
}

#[test]
fn calibration_columns_may_come_in_any_order() {
    let reversed = calibration(|t| t.iter_mut().for_each(|row| row[1..].reverse())).unwrap();
    let original = calibration(|_| {}).unwrap();
    let scenario = load_scenario(&original, "ssp245");
    let options = RunOptions {
        outputs: OutputSpec::climate(),
        ..RunOptions::default()
    };
    assert!(
        reversed.run(&scenario, &options).unwrap() == original.run(&scenario, &options).unwrap()
    );
}

/// As in Python, where pandas renames the second column and FaIR then does
/// not know the species.
#[test]
fn a_repeated_emissions_column_is_refused() {
    let repeat = |name: &str| {
        let mut table = cells(&pack_text(name));
        table[0].push("CO2 FFI".into());
        table[1..].iter_mut().for_each(|row| row.push("0".into()));
        text(&table)
    };
    let result = Scenario::from_csv(
        &species(),
        &[&repeat(HISTORY), &repeat(FUTURE)],
        &pack_text(FORCING),
    );
    let e = message(result, "repeated column");
    assert!(e.contains("duplicate") && e.contains("CO2 FFI"), "{e}");
}

fn with_forcing(edit: impl FnOnce(&mut Vec<Vec<String>>)) -> Result<Scenario, Error> {
    let mut table = cells(&pack_text(FORCING));
    edit(&mut table);
    Scenario::from_csv(
        &species(),
        &[&pack_text(HISTORY), &pack_text(FUTURE)],
        &text(&table),
    )
}

/// Python FaIR is given forcing by position and runs these.
#[test]
fn forcing_years_must_be_in_order() {
    with_forcing(|_| {}).unwrap();
    let e = message(with_forcing(|t| t[2..].reverse()), "reversed");
    assert!(e.contains("2300") && e.contains("1751"), "{e}");
    // a gap made up for by a repeated year keeps the row count
    let e = message(with_forcing(|t| t[100] = t[99].clone()), "repeated");
    assert!(e.contains("1848") && e.contains("1849"), "{e}");
}

/// As in Python FaIR, which raises a ValueError.
#[test]
fn forcing_without_a_finite_value_is_refused() {
    for bad in ["", "nan", "inf"] {
        let e = message(
            with_forcing(|t| {
                let c = column(t, "volcanic_erf");
                t[1 + 1992 - 1750][c] = bad.into();
            }),
            bad,
        );
        assert!(e.contains("volcanic_erf") && e.contains("1992"), "{e}");
    }
    let mut scenario = with_forcing(|_| {}).unwrap();
    let before = scenario.forcing_series("volcanic_erf").unwrap().to_vec();
    let all_nan = vec![f64::NAN; scenario.n_timebounds()];
    message(scenario.set_forcing_series("volcanic_erf", all_nan), "NaN");
    assert_eq!(scenario.forcing_series("volcanic_erf").unwrap(), before);
}

#[test]
fn a_scenario_runs_only_with_the_species_order_it_was_made_for() {
    let original = load_ensemble();
    let scenario = load_scenario(&original, "ssp245");
    let mut table = cells(&pack_text("species_configs_properties.csv"));
    table.swap(6, 7); // sulfur and black carbon
    let swapped = Ensemble::from_fair_calibrate_csv(
        SpeciesTable::from_csv(&text(&table)).unwrap(),
        &pack_text(CALIBRATION),
    )
    .unwrap();
    let options = RunOptions::default();
    let e = message(
        swapped.run_members(&scenario, 420..421, &options),
        "swapped",
    );
    assert!(e.contains("species table"), "{e}");
    // an equal table is as good as the same one
    load_ensemble()
        .run_members(&scenario, 420..421, &options)
        .unwrap();
}
