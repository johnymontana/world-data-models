//! Time a full-ensemble run natively.
//!
//! ```text
//! cargo run -p wdm-fair --release --example bench [-- scenario [runs]]
//! ```

use std::path::Path;
use std::time::Instant;

use wdm_fair::{Ensemble, Noise, OutputSpec, Reference, RunOptions, Scenario, SpeciesTable};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let scenario_name = args.next().unwrap_or_else(|| "ssp245".to_string());
    let runs: usize = args.next().map_or(Ok(20), |n| n.parse())?;
    let pack = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packs/scenarios");
    let read = |name: &str| std::fs::read_to_string(pack.join(name));

    let start = Instant::now();
    let species = SpeciesTable::from_csv(&read("species_configs_properties.csv")?)?;
    let ensemble = Ensemble::from_fair_calibrate_csv(
        species,
        &read("calibrated_constrained_parameters.csv")?,
    )?;
    let scenario = Scenario::from_csv(
        ensemble.species(),
        &[
            &read("emissions_historical.csv")?,
            &read(&format!("emissions_{scenario_name}.csv"))?,
        ],
        &read("forcing_solar_volcanic.csv")?,
    )?;
    println!("setup: {:.1} ms", start.elapsed().as_secs_f64() * 1e3);

    let ghg: Vec<usize> = ["CO2", "CH4", "N2O"]
        .iter()
        .filter_map(|n| ensemble.species().index(n))
        .collect();
    let rich = OutputSpec {
        species_forcing: ghg.clone(),
        concentration: ghg.clone(),
        airborne_emissions: ghg,
        ..OutputSpec::climate()
    };
    let cases = [
        (
            "fair 2.3, climate outputs",
            Reference::V2_3,
            Noise::Off,
            OutputSpec::climate(),
        ),
        (
            "fair 2.3, + CO2, CH4, N2O outputs",
            Reference::V2_3,
            Noise::Off,
            rich.clone(),
        ),
        (
            "fair 2.3, stochastic",
            Reference::V2_3,
            Noise::Seeded,
            OutputSpec::climate(),
        ),
        (
            "fair 2.2, + CO2, CH4, N2O outputs",
            Reference::V2_2,
            Noise::Off,
            rich,
        ),
    ];
    let steps = (ensemble.len() * scenario.n_timepoints()) as f64;
    println!(
        "{scenario_name}, {} members x {} years, one thread, {runs} runs",
        ensemble.len(),
        scenario.n_timepoints()
    );
    for (label, reference, noise, outputs) in cases {
        let options = RunOptions {
            reference,
            noise,
            outputs,
            ..RunOptions::default()
        };
        let mut times = Vec::with_capacity(runs);
        let mut checksum = 0.0;
        for _ in 0..runs {
            let start = Instant::now();
            let out = ensemble.run(&scenario, &options)?;
            times.push(start.elapsed().as_secs_f64() * 1e3);
            checksum += out.temperature[out.temperature.len() - out.n_layers];
        }
        times.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let median = times[runs / 2];
        println!(
            "  {label:<36} median {median:6.1} ms, best {:6.1} ms ({:4.0} ns per member-year)  [{checksum:.3}]",
            times[0],
            median * 1e6 / steps
        );
    }
    Ok(())
}
