use wdm_sd::{ffi::*, run, MAX_WORDS};

fn program(n: usize, stop: f64, dt: f64, init: &[f64], aux: &[f64], update: &[f64]) -> Vec<f64> {
    let mut words = vec![1., 0., stop, dt, n as f64];
    words.extend([init, aux, update].map(|block| block.len() as f64));
    for block in [init, aux, update] {
        words.extend_from_slice(block);
    }
    words
}

// Transfer from x to y at rate x. The solution is x = exp(-t), y = 1 - x.
fn transfer(dt: f64) -> Vec<f64> {
    let init = [1., 1., 13., 0., 1., 0., 13., 1.];
    let update = [
        2., 0., 4., 2., 0., 7., 6., 13., 0., // x - dt * x
        2., 1., 4., 2., 0., 7., 5., 13., 1., // y + dt * x
    ];
    program(2, 1., dt, &init, &[], &update)
}

#[test]
fn simultaneous_updates_read_the_same_row() {
    let values = run(&transfer(0.5)).unwrap();
    assert_eq!(values, [1., 0., 0.5, 0.5, 0.25, 0.75]);
}

#[test]
fn two_stocks_converge_at_first_order() {
    let errors = |dt| {
        let values = run(&transfer(dt)).unwrap();
        let last = &values[values.len() - 2..];
        let x = (-1.0_f64).exp();
        [(last[0] - x).abs(), (last[1] - (1. - x)).abs()]
    };
    let coarse = errors(1. / 64.);
    let fine = errors(1. / 128.);
    for i in 0..2 {
        // The O(dt²) correction still contributes at these finite steps.
        // Allow 1% on the limiting error ratio of two for forward Euler.
        // tolerance sd/euler: 0.02
        assert!((coarse[i] / fine[i] - 2.).abs() < 0.02);
    }
}

#[test]
fn auxiliaries_see_prior_writes_and_switch_after_the_threshold() {
    let init = [
        1., 8., 13., 0., // initial value, independent of the later switch
        2., 0., 1., 2., 8., 13., 1., // first register / 2
    ];
    let aux = [
        1., 3., 1., 5., 1., 1901., 11., 13., 0., // 3 through 1901 then 5
        2., 0., 1., 4., 9., 1., 2., 10., 13., 1., // max(min(first, 4), 2)
    ];
    let mut code = program(2, 1902., 1., &init, &aux, &[]);
    code[1] = 1900.;
    assert_eq!(run(&code).unwrap(), [8., 4., 3., 3., 5., 4.]);
}

#[test]
fn lookup_is_linear_between_knots_and_flat_outside() {
    let lookup = [
        3., 12., 3., // argument = year, three points
        1., 6., 3., 2., 4., 5., // (x, y)
        13., 0.,
    ];
    let code = program(1, 5., 1., &lookup, &lookup, &[]);
    assert_eq!(run(&code).unwrap(), [6., 6., 4., 2., 5., 5.]);
}

#[test]
fn min_and_max_keep_the_first_operand_on_a_tie() {
    let init = [
        1., -0., 1., 0., 10., 13., 0., // max(-0, 0)
        1., 0., 1., -0., 9., 13., 1., // min(0, -0)
    ];
    let row = run(&program(2, 0., 1., &init, &[], &[])).unwrap();
    assert!(row[0].is_sign_negative());
    assert!(row[1].is_sign_positive());
}

#[test]
fn rejects_bad_sizes_and_time_grids() {
    let good = transfer(0.5);
    for i in 0..good.len() {
        assert!(run(&good[..i]).is_err(), "truncation at {i}");
    }
    for (index, bad) in [
        (0, 2.),
        (1, 2.),
        (2, 1e30),
        (3, 0.),
        (3, 0.3),
        (3, -1.),
        (4, 0.),
        (4, 1e30),
        (5, 0.5),
        (6, f64::MAX),
        (7, -1.),
        (9, f64::NAN),
        (9, f64::INFINITY),
    ] {
        let mut code = good.clone();
        code[index] = bad;
        assert!(run(&code).is_err(), "{index} = {bad}");
    }
    let mut trailing = good;
    trailing.push(0.);
    assert!(run(&trailing).is_err());
    assert!(run(&vec![1.; MAX_WORDS + 1]).is_err());
    let large = program(4096, 2000., 1., &[], &[], &[]);
    assert!(run(&large).unwrap_err().contains("oversized output"));
    let long = program(1, 65536., 1., &[], &vec![3.; 65536], &[]);
    assert!(run(&long).unwrap_err().contains("too many words"));
    let mut repeated = transfer(1.);
    repeated[1] = 1e16;
    repeated[2] = 1e16 + 2.;
    assert!(run(&repeated).unwrap_err().contains("too small"));
}

#[test]
fn rejects_malformed_blocks_before_stepping() {
    let init = [1., 1., 13., 0.];
    for bad in [
        &[99.][..],
        &[5.],
        &[1.],
        &[1., 1.],
        &[1., 1., 13.],
        &[1., 1., 13., 0.5],
        &[2., 1., 13., 0.],
        &[2., -1., 13., 0.],
        &[3., 12., 1., 1., 2., 13., 0.],
        &[3., 12., 2., 1., 2., 1., 3., 13., 0.],
        &[3., 12., 100.],
        &[3., 3., 13., 0.],
        &[3.; 129],
    ] {
        let code = program(1, 0., 1., &init, bad, &[]);
        assert!(run(&code).is_err(), "{bad:?}");
    }
    assert!(run(&program(2, 1., 1., &init, &[], &[])).is_err());
    assert!(run(&program(1, 1., 1., &[2., 0., 13., 0.], &[], &[])).is_err());
    assert!(run(&program(1, 1., 1., &init, &init, &init)).is_err());
}

#[test]
fn rejects_non_finite_intermediates_even_if_clamped() {
    let init = [1., 1., 1., 0., 8., 1., 3., 9., 13., 0.]; // min(1 / 0, 3)
    let error = run(&program(1, 0., 1., &init, &[], &[])).unwrap_err();
    assert!(error.contains("non-finite"));
}

#[test]
fn c_interface_reports_errors_and_keeps_results_after_input_is_freed() {
    let code = transfer(0.5);
    let input = wdm_sd_alloc(code.len());
    assert!(!input.is_null());
    unsafe {
        input.copy_from_nonoverlapping(code.as_ptr(), code.len());
        assert!(wdm_sd_run(input, 1).is_null());
        let error = std::slice::from_raw_parts(wdm_sd_last_error_ptr(), wdm_sd_last_error_len());
        assert!(std::str::from_utf8(error).unwrap().contains("truncated"));

        let output = wdm_sd_run(input, code.len());
        wdm_sd_free(input, code.len());
        assert!(!output.is_null());
        let values =
            std::slice::from_raw_parts(wdm_sd_output_ptr(output), wdm_sd_output_len(output));
        assert_eq!(values, run(&code).unwrap());
        wdm_sd_output_free(output);
    }
}
