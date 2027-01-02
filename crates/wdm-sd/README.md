# wdm-sd

The [compiler](../../app/src/lib/models/sd/) orders the equations of a
system dynamics graph. This crate executes them in 64-bit floating point
on a fixed time grid. It has no dependencies. The equations, constants,
delay stocks and lookup points all come from the program.

For the 1974 World3 model, the compiler emits forward Euler updates
`stock(t + dt) = stock(t) + dt * net_flow(t)`. See
[World3 validation](../../validation/world3/README.md) for the reference
runs with PyWorld3 1.1. A separate [two-stock test](tests/interpreter.rs)
checks first-order convergence against an exact solution.

## Running a program

Rust's `wdm_sd::run(&program)` returns a `Result<Vec<f64>, String>`.
In JavaScript, pass the verified module bytes and a compiled program.

```js
import { instantiate } from "./js/wdm-sd.mjs";
const sd = await instantiate(bytes);
const values = sd.run(program);
```

The returned `Float64Array` is an independent copy. Both interfaces put
register `r` at step `i` in `values[i * n + r]`, starting with step zero and
including the stop time. The wrapper owns and frees the buffers of the
[C interface](src/ffi.rs). To compare bytes with a native run, pipe the
program through `cargo run --locked -p wdm-sd --example sd_run`. Both streams
use little-endian f64 words.

## Program version 1

The first eight words are `1, start, stop, dt, n, initLength, auxLength,
updateLength`. The three blocks follow in that order. Lengths count f64
words. Register indices start at zero. The time span must be an integer
multiple of a positive `dt`.

1. The initial block writes every register once in dependency order.
   The interpreter records this row without recomputing the auxiliaries.
2. Before each advance, the update block reads the recorded row. All
   stock updates therefore take effect together. Each expression gives the
   entire new value, including any factors of `dt`.
3. At the new time the auxiliary block runs in dependency order. Its writes
   are visible immediately. The interpreter records the new row and
   repeats from step 2 until the stop time.

Expressions are in postfix order. Each ends with a write that consumes the
single remaining value. An operand following an opcode is a program word.

| Opcode | Following words | Effect |
| --- | --- | --- |
| 1 | value | Push a literal |
| 2 | register | Push a register value |
| 3, 4 | | Push the year or `dt`, respectively |
| 5, 6, 7, 8, 9, 10 | | Replace `a b` by `a+b`, `a-b`, `a*b`, `a/b`, `min(a,b)` or `max(a,b)` |
| 11 | | Replace `before after threshold` by `before` through the threshold year and `after` thereafter |
| 12 | count, then pairs of x and y | Interpolate the top value linearly, holding the end values beyond the range. At least two points with increasing x are required |
| 13 | register | Write the result |

The interpreter rejects non-finite inputs or results, malformed blocks,
repeated assignments within a time step and reads before initialisation.
It limits a program to 262,144 words, 4,096 registers, 128 stacked values,
65,536 steps and 4,194,304 output values. The repeated blocks together
may account for at most 64 million words over the run.
