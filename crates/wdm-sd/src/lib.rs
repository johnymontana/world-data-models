//! System dynamics from the graph compiled by `app/src/lib/models/sd/`.
//! The graph supplies the equations and their sources, including all stages
//! of a delay. The interpreter supplies arithmetic and simultaneous updates.
//! See the crate README for the word format and [`ffi`] for the C interface.

pub mod ffi;

/// Maximum number of f64 words, including the header and lookup tables.
pub const MAX_WORDS: usize = 262_144;
const MAX_REGISTERS: usize = 4096;
const MAX_STEPS: usize = 65_536;
const MAX_VALUES: usize = 4_194_304;
const MAX_STACK: usize = 128;

#[derive(Clone, Copy)]
enum Op<'a> {
    Literal(f64),
    Load(usize),
    Year,
    Dt,
    Add,
    Sub,
    Mul,
    Div,
    Min,
    Max,
    Switch,
    Lookup(&'a [[f64; 2]]),
    Write(usize),
}

fn take<'a>(words: &mut &'a [f64], count: usize) -> Result<&'a [f64], String> {
    let (values, rest) = words.split_at_checked(count).ok_or("truncated program")?;
    *words = rest;
    Ok(values)
}

fn integer(value: f64, limit: usize, what: &str) -> Result<usize, String> {
    if value.fract() != 0.0 || value < 0.0 || value > limit as f64 {
        return Err(format!("invalid {what}: {value}"));
    }
    Ok(value as usize)
}

// Decode once, checking all blocks even if the run has just one row.
// The auxiliary and stock blocks share a bitmap so their writes cannot overlap.
fn decode<'a>(
    mut words: &'a [f64],
    written: &mut [bool],
    initial: bool,
) -> Result<Vec<Op<'a>>, String> {
    let mut code = Vec::new();
    let mut depth: usize = 0;
    while !words.is_empty() {
        let opcode = take(&mut words, 1)?[0];
        let (op, inputs) = match opcode {
            1.0 => (Op::Literal(take(&mut words, 1)?[0]), 0),
            2.0 | 13.0 => {
                let id = integer(take(&mut words, 1)?[0], written.len() - 1, "register")?;
                if opcode == 13.0 {
                    if depth != 1 {
                        return Err(format!("expected one value to write register {id}"));
                    }
                    if written[id] {
                        return Err(format!("duplicate write to register {id}"));
                    }
                    written[id] = true;
                    code.push(Op::Write(id));
                    depth = 0;
                    continue;
                }
                if initial && !written[id] {
                    return Err(format!("read before initialising register {id}"));
                }
                (Op::Load(id), 0)
            }
            3.0 => (Op::Year, 0),
            4.0 => (Op::Dt, 0),
            5.0 => (Op::Add, 2),
            6.0 => (Op::Sub, 2),
            7.0 => (Op::Mul, 2),
            8.0 => (Op::Div, 2),
            9.0 => (Op::Min, 2),
            10.0 => (Op::Max, 2),
            11.0 => (Op::Switch, 3),
            12.0 => {
                let n = integer(take(&mut words, 1)?[0], MAX_WORDS / 2, "lookup size")?;
                let (points, _) = take(&mut words, n * 2)?.as_chunks::<2>();
                if n < 2 || points.windows(2).any(|p| p[0][0] >= p[1][0]) {
                    return Err("lookup needs at least two points with increasing x".into());
                }
                (Op::Lookup(points), 1)
            }
            _ => return Err(format!("unknown opcode {opcode}")),
        };
        depth = depth.checked_sub(inputs).ok_or("stack underflow")? + 1;
        if depth > MAX_STACK {
            return Err("stack overflow".into());
        }
        code.push(op);
    }
    if depth != 0 {
        return Err("unused values on the stack".into());
    }
    Ok(code)
}

// Linear between knots, constant outside. Return the tabulated value exactly
// at a knot and use the slope first between knots, as in NumPy interp.
fn lookup(points: &[[f64; 2]], x: f64) -> f64 {
    let right = points.partition_point(|p| p[0] < x);
    if right == points.len() {
        return points[right - 1][1];
    }
    let [x1, y1] = points[right];
    if right == 0 || x == x1 {
        return y1;
    }
    let [x0, y0] = points[right - 1];
    y0 + (y1 - y0) / (x1 - x0) * (x - x0)
}

fn evaluate(
    code: &[Op],
    registers: &mut [f64],
    previous: Option<&[f64]>,
    year: f64,
    dt: f64,
) -> Result<(), String> {
    // decode checked every stack depth and index.
    let mut stack = [0.0; MAX_STACK];
    let mut depth = 0;
    for &op in code {
        let mut pop = || {
            depth -= 1;
            stack[depth]
        };
        let value = match op {
            Op::Literal(x) => x,
            Op::Load(id) => previous.unwrap_or(registers)[id],
            Op::Year => year,
            Op::Dt => dt,
            Op::Add => pop() + pop(),
            Op::Sub => {
                let rhs = pop();
                pop() - rhs
            }
            Op::Mul => pop() * pop(),
            Op::Div => {
                let rhs = pop();
                pop() / rhs
            }
            // Keep the left operand on ties, even for opposite signed zeros.
            // f64::min and f64::max can choose different zeros across targets.
            Op::Min | Op::Max => {
                let rhs = pop();
                let lhs = pop();
                let take_rhs = match op {
                    Op::Min => rhs < lhs,
                    _ => rhs > lhs,
                };
                if take_rhs {
                    rhs
                } else {
                    lhs
                }
            }
            Op::Switch => {
                let threshold = pop();
                let after = pop();
                let before = pop();
                if year <= threshold {
                    before
                } else {
                    after
                }
            }
            Op::Lookup(points) => lookup(points, pop()),
            Op::Write(id) => {
                registers[id] = pop();
                continue;
            }
        };
        if !value.is_finite() {
            return Err(format!("non-finite value at year {year}"));
        }
        stack[depth] = value;
        depth += 1;
    }
    Ok(())
}

/// Run a version 1 program and return all registers at each time, endpoints
/// included. The World3 compiler emits forward Euler updates
/// `stock(t + dt) = stock(t) + dt * net_flow(t)` following PyWorld3 1.1.
/// Each stock reads the same row, even when two stocks depend on each other.
/// Invalid programs, excessive sizes and non-finite results return an error.
pub fn run(mut program: &[f64]) -> Result<Vec<f64>, String> {
    if program.len() > MAX_WORDS {
        return Err("program too long".into());
    }
    if !program.iter().all(|x| x.is_finite()) {
        return Err("non-finite program word".into());
    }
    let header = take(&mut program, 8)?;
    if header[0] != 1.0 {
        return Err(format!("unsupported program version {}", header[0]));
    }
    let (start, stop, dt) = (header[1], header[2], header[3]);
    if dt <= 0.0 || stop < start {
        return Err("expected positive dt and stop >= start".into());
    }
    let count = (stop - start) / dt;
    let steps = integer(count.round(), MAX_STEPS, "step count")?;
    // Allow roundoff from subtracting calendar years and dividing by a decimal dt.
    if (steps as f64 - count).abs() > 1e-9 || (steps == 0 && stop != start) {
        return Err("stop must be a whole number of steps from start".into());
    }
    let n = integer(header[4], MAX_REGISTERS, "register count")?;
    if n == 0 || (steps + 1) * n > MAX_VALUES {
        return Err("empty or oversized output".into());
    }
    let mut block = |length| take(&mut program, integer(length, MAX_WORDS, "block length")?);
    let init = block(header[5])?;
    let aux = block(header[6])?;
    let update = block(header[7])?;
    if !program.is_empty() {
        return Err("trailing program words".into());
    }
    if (aux.len() + update.len()).saturating_mul(steps) > 64_000_000 {
        return Err("too many words to evaluate".into());
    }

    let mut written = vec![false; n];
    let init = decode(init, &mut written, true)?;
    if let Some(id) = written.iter().position(|&set| !set) {
        return Err(format!("missing initial value for register {id}"));
    }
    written.fill(false);
    let aux = decode(aux, &mut written, false)?;
    let update = decode(update, &mut written, false)?;

    let mut registers = vec![0.0; n];
    let mut output = Vec::with_capacity((steps + 1) * n);
    evaluate(&init, &mut registers, None, start, dt)?;
    let mut last_year = start;
    for step in 0..=steps {
        let year = if step == steps {
            stop
        } else {
            start + step as f64 * dt
        };
        if step > 0 {
            if year <= last_year {
                return Err("dt is too small to advance the year".into());
            }
            last_year = year;
            evaluate(&aux, &mut registers, None, year, dt)?;
        }
        output.extend_from_slice(&registers);
        if step < steps {
            let previous = &output[step * n..];
            evaluate(&update, &mut registers, Some(previous), year, dt)?;
        }
    }
    Ok(output)
}
