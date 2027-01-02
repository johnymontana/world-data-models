//! Finite inputs can still overflow the solvers, diagnostics or returned metrics.

use wdm_ebm::{ffi, LatitudeModel, Params, Start, SweepVariable, TwoLayer};

fn too_large<T>(result: Result<T, String>) {
    let Err(message) = result else {
        panic!("expected an overflow error");
    };
    assert!(message.contains("too large to compute with"), "{message}");
}

fn model(params: Params) -> LatitudeModel {
    LatitudeModel::new(params, 180).unwrap()
}

#[test]
fn an_invalid_change_of_temperature_is_never_convergence() {
    let base = Params::default();
    for params in [
        Params {
            solar_constant: 1e308,
            ..base
        },
        Params {
            diffusivity: 1e308,
            ..base
        },
        Params {
            water_depth: 1e308,
            ..base
        },
    ] {
        let m = model(params);
        too_large(m.equilibrium(Start::Today));
        too_large(m.equilibrium(Start::Hot));
    }
}

#[test]
fn a_sweep_stops_at_an_overflow() {
    let m = model(Params::default());
    for (first, last) in [(1e308, 1.0), (1.0, 1e308)] {
        too_large(m.sweep(SweepVariable::SolarConstant, first, last, 81, Start::Hot));
    }
}

#[test]
fn transient_checks_the_steps_the_history_and_the_final_budget() {
    let m = model(Params {
        solar_constant: 1e308,
        ..Params::default()
    });
    too_large(m.transient(Start::Today, 1.0, 1));

    let m = model(Params::default());
    too_large(m.transient(Start::Today, 1e308, 2)); // elapsed years
    let mut t = vec![10.0; m.bands()];
    t[0] = 1e300; // finite temperatures and emissions, but transport overflows
    too_large(m.transient(Start::Given(&t), 1.0, 0));
}

#[test]
fn two_layer_rejects_overflow_in_the_modes_or_forcing_change() {
    let m = TwoLayer {
        feedback: 1e200,
        exchange: 1e200,
        ..TwoLayer::default()
    };
    too_large(m.run(&[0.0, 1.0], 1.0));
    too_large(TwoLayer::default().run(&[-1e308, 1e308], 1.0));
}

fn rejects_metrics(m: TwoLayer, doubling: f64, forcing: &[f64]) {
    // SAFETY: forcing has the stated length and lives through the call.
    let output = unsafe {
        ffi::wdm_ebm_two_layer(
            m.surface_capacity,
            m.deep_capacity,
            m.feedback,
            m.exchange,
            m.efficacy,
            doubling,
            forcing.as_ptr(),
            forcing.len(),
            1.0,
        )
    };
    assert!(output.is_null());
}

#[test]
fn two_layer_interface_checks_the_metrics_even_when_the_run_is_finite() {
    let m = TwoLayer {
        feedback: 0.5,
        ..TwoLayer::default()
    };
    let forcing = [0.0, 1.0];
    assert!(m.run(&forcing, 1.0).is_ok());
    assert!(m.ecs(1e308).is_infinite());
    rejects_metrics(m, 1e308, &forcing);

    // With just the initial point there is no time step to reveal a bad mode.
    let m = TwoLayer {
        feedback: 1e200,
        ..TwoLayer::default()
    };
    assert!(m.ecs(3.93).is_finite());
    assert!(!m.tcr(3.93).is_finite());
    assert!(m.run(&[0.0], 1.0).is_ok());
    rejects_metrics(m, 3.93, &[0.0]);
}
