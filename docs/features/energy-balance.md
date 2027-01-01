# Energy balance: the latitude model and the two-layer model

Status: in place, 2027-01-01. Pages `/energy-balance` and `/two-layer`, crate
[`crates/wdm-ebm`](../../crates/wdm-ebm/README.md), validation in
[`validation/ebm`](../../validation/ebm/README.md).

## Where things are

| Path | What it is |
| --- | --- |
| `crates/wdm-ebm/` | Both models, their C interface and JavaScript wrapper |
| `validation/ebm/` | References from climlab and SciPy, tolerances, how to rebuild |
| `app/src/lib/models/ebm/` | The worker and `ebmService()` |
| `app/src/lib/energy-balance/` | The labelled slider both pages use |
| `app/src/routes/energy-balance/`, `app/src/routes/two-layer/` | The pages |
| `app/e2e/energy-balance.mjs` | Browser check for both |

`ebmService().run(op, request, key)` runs `equilibrium`, `transient`, `sweep`
or `twoLayer` in one worker. With a key the latest call wins and older ones
reject with an abort (`isAbort` from `models/fair`).

## The latitude page

**Three reference climates.** With the default settings (climlab's, at 280 ppm)
three climates are stable: ice-free at 15.74 °C, ice caps down to 72.9° at
14.75 °C, and a snowball at −40.14 °C. A visitor picks which to start from, or
starts from the climate on screen, and then the order of changes matters.

**Doubling CO₂** warms the ice-cap climate by 2.84 °C: 1.85 °C is 5.35 ln 2 / B,
and the rest is ice lost, because the cap disappears altogether. Without ice, or
with nothing but ice, it is 1.85 °C.

**The sweep** changes the solar constant or CO₂ there and back. Each point
starts from the one before. Where the climate changes kind, bisection finds the
value to a millionth of the range:

| Change | Solar constant, W m⁻² | CO₂ at today's sunlight |
| --- | --- | --- |
| no ice to ice caps | 1364.9 | 278 ppm |
| ice caps to snowball | 1258.1 | 13.6 ppm |
| snowball to no ice | 1840.1 | 2.7 million ppm |
| ice caps to no ice | 1371.7 | see the page |

The last CO₂ value of the loop is far outside where the logarithmic formula
holds, and the page says so.

## The two-layer page

Parameters start at the CMIP5 mean of Geoffroy et al. (2013). The forcing is a
step, a 70-year ramp, or the median total forcing of FaIR for the scenario in
the session, edits included. The page runs FaIR itself with the `forcing`
output, because the session's run has it only if its writer asked for it, and it
never changes the session.

*Still to come* is `F/λ − T`: the warming left if the forcing stayed as it is.
It is not what follows from ending emissions.

ECS and TCR use 3.93 W m⁻² for a doubling of CO₂ (IPCC AR6 WG1, section 7.3.2).
The latitude model uses the older 5.35 ln 2 = 3.71, which its CO₂ formula gives.

## Left out

Latitude model: responding clouds, seasons, ocean currents, winds, land and
sea, ice thickness. Its tipping points are its own, not the Earth's. Two-layer
model: everything but two global temperatures; feedbacks are constant.

Runs on these pages are not written to the run registry yet.

## Measured

Node 22, the WebAssembly module, one call each on a shared 2.1 GHz Xeon core:
an equilibrium on 180 bands 0.5 to 12 ms, a sweep of 81 values there and back
0.37 s.
