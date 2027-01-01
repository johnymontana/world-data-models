# Validation of `wdm-ebm`

| File | What it is |
| --- | --- |
| `make_golden.py` | Runs the references and writes `golden/` |
| `validation.json` | The comparisons below as data, checked by `node validation/check.mjs` ([format](../README.md)) |
| `requirements.txt` | The exact package versions the committed files were made with |
| `golden/climlab.txt` | 11 equilibria, one run in time and two insolation profiles from [climlab](https://github.com/climlab/climlab) 0.9.2 (MIT) |
| `golden/two_layer.txt` | The two-layer equations under three forcings, with and without efficacy, integrated by SciPy's DOP853 |

Each line of a golden file is a name, a tab, and numbers with every digit;
lines starting with `#` say what made it.

```sh
cargo test -p wdm-ebm -- --nocapture      # needs no Python; prints the differences
```

To rebuild (Python 3.13, from the repository root, about 7 minutes):

```sh
python3.13 -m venv .venv-ebm
.venv-ebm/bin/pip install -r validation/ebm/requirements.txt
.venv-ebm/bin/python validation/ebm/make_golden.py
```

climlab's Fortran radiation codes are not needed. It warns that they are
missing, and the script silences that.

## What is compared, and how closely

Measured on x86-64 Linux, debug build.

| Test | Against | Tolerance and why | Measured |
| --- | --- | --- | --- |
| `golden.rs` equilibria | climlab, 90 and 180 bands | 1e-8 K and PW. Same bands, sunlight and ice edge give the same algebraic equations; only climlab's stopping rule (1e-10 K a year) separates them | 2.7e-11 K |
| `golden.rs` run in time | climlab, 2 years in steps of 1/1800 year | 0.004 K, the first-order error of both schemes: climlab steps emission explicitly, this model implicitly | 0.0035 K |
| `golden.rs` insolation | climlab's daily insolation over 36,000 times of the year | 1e-6 today and 2e-5 for an orbit of eccentricity 0.05: climlab's series for the Sun's position stops at e³ | passes |
| `golden.rs` default numerics | climlab, five climates without an ice edge | 0.006 K: band means of sunlight here, band centres there | 0.004 K |
| `physics.rs` tipping points | North's Legendre series, 80 modes | 0.05 W m⁻² with 1° bands, 0.0125 with 0.5°: second order in the band width | 0.036 and 0.009 W m⁻² |
| `physics.rs` published loop | climlab's documentation | the melt lies in the published bracket; 58.17 °C within 0.06 K | see below |
| `two_layer.rs` closed form | step solution, as in Geoffroy et al. (2013a) | 1e-12 K, rounding | passes |
| `two_layer.rs` integrator | DOP853 | 1e-10, its own tolerance is 1e-13 per step | 3.8e-14 |
| `two_layer.rs` FaIR | median of the six members in `validation/fair/golden/fair-2.3` | 20%, see below | −5% to +14% |

Further tests check that sunlight adds up to S₀/4, that absorbed equals
emitted at equilibrium (1e-8 W m⁻²), that the heat stored over time is the
imbalance, and that the two-layer model stores what enters at the top.

### The ice edge

climlab gives each band ice or none, so its ice line moves in steps of one
band and sticks: with 2° bands the cap at 1270 W m⁻² ends at 48° and with 1°
bands at 46°. This model puts the edge where the temperature crosses freezing
between two bands and lets a band be partly covered. The comparison with
climlab switches that off (`IceEdge::PerBand`). North's exact solution, which
has a sharp edge at any latitude, is what validates the default.

### Tipping points

Solar constant, W m⁻², with climlab's default parameters
(A = 210, B = 2, D = 0.555, a₀ = 0.3, a₂ = 0.078, αᵢ = 0.62, T_f = −10 °C):

| Change | North's solution | Model, 1° | Model, 0.5° | Model, real orbit, 1° |
| --- | --- | --- | --- | --- |
| ice caps to snowball | 1259.035 | 1259.036 | 1259.034 | 1258.07 |
| snowball to ice-free | 1834.768 | 1834.799 | 1834.775 | 1840.05 |
| ice-free to ice caps | 1359.341 | 1359.305 | 1359.332 | 1364.95 |
| ice caps to ice-free | 1367.290 | 1367.278 | 1367.289 | 1371.72 |

The first three columns use North's sunlight, `1 − 0.48 P₂`. His solution in
Legendre polynomials (North 1975, <https://doi.org/10.1175/1520-0469(1975)032%3C1301:ASTASC%3E2.0.CO;2>;
North, Cahalan and Coakley 1981, <https://doi.org/10.1029/RG019i001p00091>)
gives the solar constant for any ice edge directly. The test evaluates the
series for these parameters. Keeping just modes 0 and 2 puts the fall into
the snowball at 1238.2. Both publishers returned HTTP 403 on 2027-01-01.
The papers could not be opened from the build machine, so the series in
`physics.rs` remains unchecked against the printed equations. All four
thresholds above are calculated here.

The published numbers are from climlab's documentation, which runs the same
parameters with the real orbit
(<https://climlab.readthedocs.io/en/main/courseware/Snowball_Earth_in_the_EBM.html>,
read 2027-01-01): "still a Snowball… but just barely" at 1830, melted at 1845
with a global mean of 58.1717 °C. It also gives "about −33 ºC" for the equator
of the snowball at today's sunlight, where climlab 0.9.2 and this model have
−34.5 °C.

### Two-layer parameters

The defaults match the multi-model mean in [Table 2, p. 15 of
arXiv:2411.10768v2](https://arxiv.org/pdf/2411.10768v2#page=15), checked
on 2027-01-01. The heat capacities C and C₀ are 7.3 and 106 W yr m⁻² K⁻¹,
and the exchange γ and feedback λ are 0.73 and 1.13 W m⁻² K⁻¹. The matrix and
forcing vector in equation (16) give the same rates of change as the crate
with efficacy set to one. That paper uses a forward time step.

The crate calls [Part I of Geoffroy et al.](https://doi.org/10.1175/JCLI-D-12-00195.1)
2013a. The arXiv paper assigns that suffix to Part II. Its Table 2 gives no
original table number. Part I could not be opened from the build machine
(HTTP 403 on 2027-01-01). The step solution in `tests/two_layer.rs` was
written from the standard form and remains unchecked against the printed
solution. An independent integrator checks the model separately.

Table 2 gives a forcing of 6.9 W m⁻² for four times the CO₂ and assumes
half that for a doubling. ECS and TCR are proportional to that forcing,
so they depend on which value is used with these parameters
(`the_forcing_of_a_doubling_sets_ecs_and_tcr`):

| Forcing of a doubling, W m⁻² | ECS, K | TCR, K |
| --- | --- | --- |
| 3.45, fitted together with the parameters: the CMIP5 mean | 3.05 | 1.88 |
| 3.93, IPCC AR6: what the page uses, close to FaIR's | 3.48 | 2.14 |

### Against FaIR

FaIR's total forcing drives the two-layer model with those parameters as they
are. Warming relative to 1850–1900, °C, two-layer and FaIR:

| Scenario | 2011–2020 | 2081–2100 | 2281–2299 |
| --- | --- | --- | --- |
| ssp119 | 1.30, 1.14 | 1.68, 1.73 | 1.19, 1.16 |
| ssp245 | 1.30, 1.14 | 2.89, 2.85 | 3.35, 3.30 |
| ssp585 | 1.30, 1.14 | 4.52, 4.42 | 8.41, 8.83 |

They should differ. Per watt of forcing the CMIP5 mean model warms 8% more
than the median of these six members, both after a 70-year ramp (0.545 against
0.502 K) and at equilibrium (0.885 against 0.820 K). FaIR also has three
layers and an efficacy of about 1.3, and the median of temperatures is not the
temperature of a median; the test allows the same size again for those.

These six members are warmer than the ensemble they come from. The two-layer
page uses FaIR's full 841 members, whose median TCR is 1.79 °C where this
model's is 2.14 with the 3.93 W m⁻² of AR6, 19% more; for ssp245 in 2081–2100 it shows 2.90 °C against
FaIR's 2.53, 15% more. The page prints both TCRs beside the comparison.
