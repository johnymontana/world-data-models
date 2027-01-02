//! For comparing the native and WebAssembly builds. Both streams are raw
//! little-endian f64 words, a program in and the time-major result out.

use std::io::{self, BufWriter, Read, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    io::stdin()
        .take((wdm_sd::MAX_WORDS * 8 + 1) as u64)
        .read_to_end(&mut bytes)?;
    let (words, tail) = bytes.as_chunks::<8>();
    if !tail.is_empty() {
        return Err("partial word or oversized program".into());
    }
    let program: Vec<_> = words.iter().copied().map(f64::from_le_bytes).collect();
    let mut out = BufWriter::new(io::stdout().lock());
    for value in wdm_sd::run(&program)? {
        out.write_all(&value.to_le_bytes())?;
    }
    out.flush()?;
    Ok(())
}
