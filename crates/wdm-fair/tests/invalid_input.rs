//! Input that is missing, repeated or out of order is refused, not run with
//! a silent default. Each case starts from the scenario pack's own files and
//! breaks one thing.
//!
//! What Python FaIR 2.3.0 does with the same files, set up as in
//! `validation/fair/make_golden.py`, is noted where it differs.

mod common;

use common::{load_ensemble, load_scenario, pack_text};
use wdm_fair::{
    Ch4Method, Ensemble, Error, OutputSpec, Property, RunOptions, Scenario, SpeciesTable,
};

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

/// Python FaIR stops only at an empty cell in the `clim_c`, `clim_kappa`,
/// `clim_epsilon`, `clim_gamma`, solar and volcanic columns. It runs the
/// others: an empty `fscale_CO2` removes the forcing of CO₂ and gives 0.76 K
/// instead of 3.10 K in 2100.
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

/// The species table with one cell replaced.
fn species_with(name: &str, property: &str, value: &str) -> Result<SpeciesTable, Error> {
    let mut table = cells(&pack_text("species_configs_properties.csv"));
    let c = column(&table, property);
    let row = table.iter_mut().find(|row| row[0] == name).unwrap();
    row[c] = value.into();
    SpeciesTable::from_csv(&text(&table))
}

/// Python FaIR runs all but the last of these with the term dropped: with no
/// `forcing_efficacy` for CO₂, 0.76 K in 2100 instead of 3.10 K.
#[test]
fn a_species_needs_every_property_the_model_reads() {
    let calibrated = pack_text(CALIBRATION);
    for (name, property) in [
        ("CO2", "forcing_efficacy"),
        ("CO2", "forcing_temperature_feedback"),
        ("CO2", "g0"),
        ("CO2", "molecular_weight"),
        ("CO2", "partition_fraction0"),
        ("CH4", "ch4_lifetime_chemical_sensitivity"),
        ("CH4", "lifetime_temperature_sensitivity"),
        ("CH4", "h2o_stratospheric_factor"),
        ("CFC-12", "cl_atoms"),
        ("SF6", "greenhouse_gas_radiative_efficiency"),
        ("BC", "lapsi_radiative_efficiency"),
        ("NH3", "baseline_emissions"),
        ("CO2 AFOLU", "land_use_cumulative_emissions_to_forcing"),
        ("Aerosol-cloud interactions", "forcing_scale"),
        ("Solar", "forcing_efficacy"),
        ("CO2", "forcing_reference_concentration"),
    ] {
        for bad in ["", "nan", "inf"] {
            let table = species_with(name, property, bad).unwrap();
            let e = message(
                Ensemble::from_fair_calibrate_csv(table, &calibrated),
                property,
            );
            assert!(e.contains(name) && e.contains(property), "{e}");
        }
    }
    // the calibration supplies these, and nothing reads the others
    for (name, property) in [
        ("CO2", "iirf_0"),
        ("NOx", "ozone_radiative_efficiency"),
        ("CO2", "greenhouse_gas_radiative_efficiency"),
        ("CO2 FFI", "forcing_efficacy"),
    ] {
        let table = species_with(name, property, "").unwrap();
        Ensemble::from_fair_calibrate_csv(table, &calibrated).unwrap();
    }
    // a flag has no "does not apply"; Python takes an empty one for true
    let e = message(species_with("CO2", "greenhouse_gas", ""), "flag");
    assert!(e.contains("flag"), "{e}");
}

#[test]
fn methane_properties_follow_the_method_at_load_and_at_run() {
    let calibrated = pack_text(CALIBRATION);
    let options = RunOptions {
        ch4_method: Ch4Method::Leach2021,
        outputs: OutputSpec::climate(),
        ..RunOptions::default()
    };
    let load = |table| {
        Ensemble::from_fair_calibrate_csv_with_ch4_method(table, &calibrated, options.ch4_method)
    };

    // Only Leach2021 needs g0 for methane. Check it both at load and
    // when switching methods after loading with the default.
    let table = species_with("CH4", "g0", "").unwrap();
    let e = message(load(table.clone()), "missing g0 at load");
    assert!(e.contains("CH4") && e.contains("g0"), "{e}");
    let ensemble = Ensemble::from_fair_calibrate_csv(table, &calibrated).unwrap();
    let scenario = load_scenario(&ensemble, "ssp245");
    let e = message(
        ensemble.run_members(&scenario, 0..1, &options),
        "missing g0 at run",
    );
    assert!(e.contains("CH4") && e.contains("g0"), "{e}");

    // Removing a sensitivity used only by the default leaves Leach2021 unchanged.
    let complete = load(species()).unwrap();
    let expected = complete.run_members(&scenario, 0..1, &options).unwrap();
    let table = species_with("CH4", "lifetime_temperature_sensitivity", "").unwrap();
    let ensemble = load(table).unwrap();
    let out = ensemble.run_members(&scenario, 0..1, &options).unwrap();
    assert!(!out.temperature.is_empty());
    assert_eq!(out, expected);
}

/// The same for members changed after loading.
#[test]
fn a_member_without_a_value_does_not_run() {
    let mut ensemble = calibration(|_| {}).unwrap();
    let scenario = load_scenario(&ensemble, "ssp245");
    let co2 = ensemble.species().index("CO2").unwrap();
    ensemble.members_mut()[1]
        .overrides
        .push((Property::ForcingScale, co2, f64::NAN));
    let options = RunOptions::default();
    ensemble.run_members(&scenario, 0..1, &options).unwrap();
    let e = message(ensemble.run(&scenario, &options), "NaN override");
    assert!(e.contains("CO2") && e.contains("forcing_scale"), "{e}");
}

/// A calibration column is needed only if the species table has the species
/// it is for.
#[test]
fn a_smaller_species_table_needs_fewer_columns() {
    // without some species, and without the calibration columns starting so
    let load = |species: &[&str], prefixes: &[&str]| {
        let mut table = cells(&pack_text("species_configs_properties.csv"));
        table.retain(|row| !species.contains(&row[0].as_str()));
        let keep = |name: &String| !prefixes.iter().any(|p| name.starts_with(p));
        let calibration = cells(&pack_text(CALIBRATION));
        let kept: Vec<Vec<String>> = calibration
            .iter()
            .map(|row| {
                let cells = row.iter().zip(&calibration[0]);
                cells
                    .filter(|(_, name)| keep(name))
                    .map(|(cell, _)| cell.clone())
                    .collect()
            })
            .collect();
        Ensemble::from_fair_calibrate_csv(SpeciesTable::from_csv(&text(&table))?, &text(&kept))
    };

    let ensemble = load(&["NH3"], &["ari_NH3"]).unwrap();
    assert_eq!(ensemble.species().len(), 60);
    let without_nh3 = |name: &str| {
        let mut table = cells(&pack_text(name));
        let c = column(&table, "NH3");
        table.iter_mut().for_each(|row| drop(row.remove(c)));
        text(&table)
    };
    let scenario = Scenario::from_csv(
        ensemble.species(),
        &[&without_nh3(HISTORY), &without_nh3(FUTURE)],
        &pack_text(FORCING),
    )
    .unwrap();
    let options = RunOptions {
        outputs: OutputSpec::climate(),
        ..RunOptions::default()
    };
    let out = ensemble.run_members(&scenario, 0..1, &options).unwrap();
    let t2100 = out.temperature[(2100 - 1750) * out.n_layers];
    // Python fair 2.3.0 on the same files
    assert!((t2100 / 2.015438133714315 - 1.0).abs() < 1e-10, "{t2100}");

    load(&["Volcanic"], &["fscale_Volcanic"]).unwrap();
    load(&["Ozone"], &["o3_"]).unwrap();
    load(&["Aerosol-radiation interactions"], &["ari_"]).unwrap();
    load(&["Aerosol-cloud interactions"], &["aci_"]).unwrap();
    load(&["Land use"], &["fscale_Land use"]).unwrap();

    // still needed for the species that are there, and refused for others
    let e = message(load(&["NH3"], &["ari_NH3", "ari_NOx"]), "ari_NOx");
    assert!(e.contains("no column") && e.contains("ari_NOx"), "{e}");
    let e = message(load(&["NH3"], &[]), "ari_NH3");
    assert!(e.contains("unknown species") && e.contains("NH3"), "{e}");
}

/// Python FaIR takes any number.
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
