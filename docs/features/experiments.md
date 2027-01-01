# Experiments

An experiment turns one open question into something to try.

## Sensitivity: the measure of fit

Written down before the first run, and not changed since to make a result look
better or worse.

**Model.** The two-layer model with the CMIP5 mean for everything but λ, driven
by FaIR's median forcing for SSP2-4.5: total forcing + (factor − 1) × aerosol
forcing. λ = 3.93 / ECS (W m⁻², IPCC AR6, for a doubling of CO₂).

**Record.** The IGCC multi-dataset mean. Both are taken relative to their own
mean over 1850–1900. A model year is the mean of its two ends.

**Error of a pair, E.** The root-mean-square difference between model and record
over ten-year means: the ten years that end in the record's last complete year,
the ten before those, and so on, as far as full decades reach back to 1850. Ten
years, because the model has no El Niño and no weather, and a single year's
scatter would hide the difference between pairs.

**Spread between datasets, S.** HadCRUT5, ERA5 and JMA, on the common baseline of
the observations page. In each of those decades that at least two of them cover:
the highest minus the lowest ten-year mean. S is the root mean square of these.

**Close.** A pair is close if E ≤ E(best) + S, with E(best) the smallest error
among all pairs the two sliders can make: sensitivity 1.5 to 6 °C in steps of
0.25, aerosol factor 0 to 2 in steps of 0.1. In words: the datasets differ from
each other by more than this pair differs in fit from the best one, so the record
cannot tell them apart.

It is a teaching comparison and not an assessment.
