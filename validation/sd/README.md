# System dynamics interpreter

The [Rust interpreter](../../crates/wdm-sd/README.md) evaluates equations
compiled from a graph. Its check uses a transfer between two stocks. One
stock loses material at a rate equal to its current amount and the other
gains it at the same rate. Starting with `x = 1` and `y = 0`, the equations
`dx/dt = -x` and `dy/dt = x` give `x(t) = exp(-t)` and `y(t) = 1 - exp(-t)`.
No external data or reference program is needed.

The [convergence test](../../crates/wdm-sd/tests/interpreter.rs) compares
the two errors at time 1 for each stock, using steps of 1/64 and 1/128.
Forward Euler has first-order global error. For example,
`x(1) = (1 - h)^(1/h)` in the discrete solution, so the leading error is
`-h / (2e)`. Halving the step should halve the error. The allowed difference
of 0.02 from a ratio of 2 leaves 1% for the higher-order terms at these
finite step sizes. A separate check verifies the exact discrete rows for
a step of 1/2, including the use of the old value of `x` for both updates.

The [World3 tests](../../app/src/lib/models/sd/world3.test.ts) pass the same
compiled standard program to WebAssembly and the native `sd_run` example.
They compare every output byte in little-endian order. The
[World3 record](../world3/README.md) covers the numerical comparison with
PyWorld3 for two scenarios.

Run from the repository root with the Rust WebAssembly target installed
and the app dependencies available.

```sh
cargo test --locked -p wdm-sd
cd app
npm test -- src/lib/models/sd/world3.test.ts
```
