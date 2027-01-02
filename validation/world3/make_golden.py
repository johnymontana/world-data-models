#!/usr/bin/env python3
"""Capture two offline PyWorld3 1.1 runs with their full delay histories."""

import csv
from importlib.metadata import version
from pathlib import Path

import numpy as np
from pyworld3 import World3

HERE = Path(__file__).resolve().parent
STOCKS = "p1 p2 p3 p4 ic sc al pal uil lfert ppol nr".split()
SMOOTHS = "ehspc aiopc lufd ai pfr".split()
PLOT = "nrfr iopc fpc pop ppolx".split()
# ppapr is both a flow and the output of a three-stage delay, saved below.
FLOWS = "b mat1 mat2 mat3 d1 d2 d3 d4 icir icdr scir scdr ldr ler lrui lfd lfr ppasr nrur".split()
DIAGNOSTICS = "hsapc luf cai fr le fcapc ppgr io so f cuf fcaor fioai".split()


def run(**constants):
    model = World3()
    model.init_world3_constants(**constants)
    model.init_world3_variables()
    model.set_world3_table_functions()
    model.set_world3_delay_functions()
    model.run_world3()
    if not np.array_equal(model.time, np.arange(1900, 2100.5, 0.5)):
        raise ValueError("Unexpected reference time grid")
    if model.nr[0] != model.nri:
        raise ValueError("Initial resource stock differs from nri")
    return model


def write(filename, model):
    columns = {"time": model.time}
    for name in STOCKS + SMOOTHS:
        columns[name] = getattr(model, name)

    # The public delayed series is stage three. Include the two internal
    # stocks as well, using the same units as the public series.
    for name, delay in [
        ("ple", model.dlinf3_le),
        ("diopc", model.dlinf3_iopc),
        ("fcfpc", model.dlinf3_fcapc),
        ("ppapr", model.delay3_ppgr),
    ]:
        first, second, third = delay.out_arr.T
        if not np.array_equal(third, getattr(model, name)):
            raise ValueError(f"Unexpected third delay stage for {name}")
        columns[name + "1"] = first
        columns[name + "2"] = second
        columns[name] = third

    for name in PLOT + FLOWS + DIAGNOSTICS:
        columns[name] = getattr(model, name)
    for name, values in columns.items():
        if values.shape != model.time.shape or not np.isfinite(values).all():
            raise ValueError(f"Invalid series {name} in {filename}")

    with (HERE / filename).open("w", encoding="ascii", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(columns)
        for row in zip(*columns.values(), strict=True):
            writer.writerow(map(float, row))


if __name__ == "__main__":
    if version("pyworld3") != "1.1":
        raise SystemExit("Install validation/world3/requirements.txt first")
    standard = run()
    write("standard.csv", standard)
    write("double-nri.csv", run(nri=2 * standard.nri))
