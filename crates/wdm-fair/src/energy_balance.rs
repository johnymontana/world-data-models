//! The energy balance model: how forcing becomes warming.
//!
//! FaIR uses the stochastic *n*-layer ocean model of Cummins, Stephenson and
//! Stott (2020), *Optimal estimation of stochastic energy balance model
//! parameters*, J. Climate 33(18). Layer 1 is the surface (atmosphere, land
//! and ocean mixed layer); deeper layers only exchange heat with their
//! neighbours:
//!
//! ```text
//! C₁ dT₁/dt = F − κ₁T₁ − ε₁κ₂(T₁ − T₂) + ξ
//! Cᵢ dTᵢ/dt = κᵢ(Tᵢ₋₁ − Tᵢ) − εᵢκᵢ₊₁(Tᵢ − Tᵢ₊₁)        1 < i < n
//! Cₙ dTₙ/dt = κₙ(Tₙ₋₁ − Tₙ)
//! ```
//!
//! `Cᵢ` are heat capacities (W yr m⁻² K⁻¹), `κ₁` is the climate feedback
//! parameter and the other `κᵢ` are heat transfer coefficients
//! (W m⁻² K⁻¹). `εᵢ` is 1 except in the layer above the deepest one, where
//! it is the *deep ocean efficacy* that lets the pattern of warming change
//! the feedback over time (Geoffroy et al. 2013). `F` is the effective
//! radiative forcing, to which the model adds red noise: a forcing
//! `ζ` obeying `dζ/dt = −γ(ζ − F) + η`, so the surface layer feels `ζ`
//! rather than `F`. `η` and `ξ` are white noise with standard deviations
//! `σ_η` and `σ_ξ`.
//!
//! With the state `x = (ζ, T₁, …, Tₙ)` this is the linear system
//! `dx/dt = A x + b F + noise`, with `b = (γ, 0, …, 0)`. Holding `F`
//! constant over a step of one year gives the exact update
//!
//! ```text
//! x(t+1) = e^A x(t) + A⁻¹(e^A − I) b · F + w,      w ~ N(0, Q_d)
//! ```
//!
//! [`EnergyBalance`] holds `e^A` and `A⁻¹(e^A − I) b`. In a deterministic run
//! `w = 0`, and `ζ` simply relaxes towards the forcing at rate `γ`.

use crate::constants::doubling_time_1pct;
use crate::linalg::{cholesky_psd, expm, lu_factor, lu_solve, matmul, solve_tridiagonal};
use crate::linalg::{symmetric_eigen, ExpmVariant};
use crate::Error;

/// Parameters of the energy balance model for one ensemble member.
#[derive(Debug, Clone, PartialEq)]
pub struct ClimateConfig {
    /// Heat capacity `Cᵢ` of each layer, surface first, W yr m⁻² K⁻¹.
    pub ocean_heat_capacity: Vec<f64>,
    /// `κ₁` (climate feedback) then the heat transfer coefficients, W m⁻² K⁻¹.
    pub ocean_heat_transfer: Vec<f64>,
    /// Deep ocean efficacy `ε`.
    pub deep_ocean_efficacy: f64,
    /// Rate `γ` at which the stochastic forcing relaxes to the forcing, yr⁻¹.
    pub gamma_autocorrelation: f64,
    /// Standard deviation `σ_η` of the forcing noise, W m⁻² yr⁻½.
    pub sigma_eta: f64,
    /// Standard deviation `σ_ξ` of the surface heat-flux noise, W m⁻² yr½.
    /// Unlike `σ_η` it is not the noise of a rate of change of forcing: it
    /// makes the variance of `T₁` grow at the rate `(σ_ξ/C₁)²` K² yr⁻¹. That
    /// is before damping, which takes away part of it within the year; the
    /// variance added over a whole year is in [`EnergyBalance::noise_covariance`].
    pub sigma_xi: f64,
    /// Effective radiative forcing from a quadrupling of CO₂, W m⁻². Only
    /// used to report climate sensitivity.
    pub forcing_4co2: f64,
    /// Seed for this member's internal variability.
    pub seed: u64,
}

/// The discretised energy balance model of one member.
#[derive(Debug, Clone)]
pub struct EnergyBalance {
    n_state: usize,
    matrix: Vec<f64>,
    matrix_d: Vec<f64>,
    forcing_vector_d: Vec<f64>,
}

impl EnergyBalance {
    /// Build `A`, `e^A` and `A⁻¹(e^A − I) b` for a timestep of one year.
    ///
    /// The matrix exponential follows SciPy's algorithm and the solve is the
    /// tridiagonal elimination SciPy selects for this matrix, so the result
    /// matches FaIR's to rounding error.
    pub fn new(config: &ClimateConfig) -> Result<Self, Error> {
        Self::with_expm(config, ExpmVariant::SciPy)
    }

    /// As [`EnergyBalance::new`], choosing how the order-13 Padé approximant
    /// is evaluated; see [`ExpmVariant`].
    pub fn with_expm(config: &ClimateConfig, variant: ExpmVariant) -> Result<Self, Error> {
        let c = &config.ocean_heat_capacity;
        let k = &config.ocean_heat_transfer;
        let n_box = c.len();
        if n_box < 2 || k.len() != n_box {
            return Err(Error::new(
                "the energy balance model needs at least two layers, with one heat \
                 capacity and one heat transfer coefficient each",
            ));
        }
        let n = n_box + 1;
        let mut eps = vec![1.0; n_box];
        eps[n_box - 2] = config.deep_ocean_efficacy;

        let mut a = vec![0.0; n * n];
        // stochastic forcing: dζ/dt = −γ ζ + γ F
        a[0] = -config.gamma_autocorrelation;
        // the surface layer is heated by ζ
        a[n] = 1.0 / c[0];
        // surface layer
        a[n + 1] = -(k[0] + eps[0] * k[1]) / c[0];
        a[n + 2] = eps[0] * k[1] / c[0];
        // intermediate layers
        for row in 1..n_box - 1 {
            let r = (row + 1) * n + row;
            a[r] = k[row] / c[row];
            a[r + 1] = -(k[row] + eps[row] * k[row + 1]) / c[row];
            a[r + 2] = eps[row] * k[row + 1] / c[row];
        }
        // deepest layer
        let last = n_box - 1;
        a[n * n - 2] = k[last] / c[last];
        a[n * n - 1] = -k[last] / c[last];

        let matrix_d = expm(&a, n, variant);
        // (e^A − I) b with b = (γ, 0, …): γ times the first column
        let mut rhs: Vec<f64> = (0..n)
            .map(|i| {
                (matrix_d[i * n] - if i == 0 { 1.0 } else { 0.0 }) * config.gamma_autocorrelation
            })
            .collect();
        let sub: Vec<f64> = (0..n - 1).map(|i| a[(i + 1) * n + i]).collect();
        let diag: Vec<f64> = (0..n).map(|i| a[i * n + i]).collect();
        let sup: Vec<f64> = (0..n - 1).map(|i| a[i * n + i + 1]).collect();
        solve_tridiagonal(&sub, &diag, &sup, &mut rhs)
            .map_err(|_| Error::new("the energy balance matrix is singular"))?;
        if matrix_d.iter().chain(&rhs).any(|v| !v.is_finite()) {
            return Err(Error::new(
                "the energy balance parameters give a non-finite model",
            ));
        }
        Ok(Self {
            n_state: n,
            matrix: a,
            matrix_d,
            forcing_vector_d: rhs,
        })
    }

    /// Size of the state vector: the number of layers plus one.
    pub fn n_state(&self) -> usize {
        self.n_state
    }

    /// The continuous-time matrix `A`, row-major.
    pub fn matrix(&self) -> &[f64] {
        &self.matrix
    }

    /// The one-year propagator `e^A`, row-major.
    pub fn matrix_d(&self) -> &[f64] {
        &self.matrix_d
    }

    /// The one-year response to constant unit forcing, `A⁻¹(e^A − I) b`.
    pub fn forcing_vector_d(&self) -> &[f64] {
        &self.forcing_vector_d
    }

    /// Advance the state by one year: `new = e^A old + f_d · forcing + noise`.
    ///
    /// `forcing` is the efficacy-weighted total forcing over the step.
    #[inline]
    pub fn step(&self, old: &[f64], forcing: f64, noise: Option<&[f64]>, new: &mut [f64]) {
        let n = self.n_state;
        let e = &self.matrix_d;
        for r in 0..n {
            let row = &e[r * n..(r + 1) * n];
            let product = if n == 4 {
                // the order the reference's BLAS adds the four products in
                (row[0] * old[0] + row[2] * old[2]) + (row[1] * old[1] + row[3] * old[3])
            } else {
                row.iter().zip(old).map(|(a, b)| a * b).sum()
            };
            let mut value = product + self.forcing_vector_d[r] * forcing;
            if let Some(noise) = noise {
                value += noise[r];
            }
            new[r] = value;
        }
    }

    /// Covariance `Q_d` of the noise added to the state over one year.
    ///
    /// The continuous model has noise covariance `Q = diag(σ_η², (σ_ξ/C₁)², 0, …)`.
    /// With `P` the stationary covariance, the solution of the Lyapunov
    /// equation `A P + P Aᵀ + Q = 0`, the covariance accumulated over one
    /// step is `Q_d = P − e^A P e^{Aᵀ}`. This is the form FaIR 2.3 uses; it is
    /// equal to the Van Loan (1978) integral used by FaIR 2.2 but does not
    /// lose precision when `γ` is large.
    pub fn noise_covariance(&self, config: &ClimateConfig) -> Result<Vec<f64>, Error> {
        let n = self.n_state;
        let a = &self.matrix;
        let mut q = vec![0.0; n * n];
        q[0] = config.sigma_eta * config.sigma_eta;
        let xi = config.sigma_xi / config.ocean_heat_capacity[0];
        q[n + 1] = xi * xi;

        // (A ⊗ I + I ⊗ A) vec(P) = −vec(Q), with vec() row-major
        let nn = n * n;
        let mut system = vec![0.0; nn * nn];
        for i in 0..n {
            for j in 0..n {
                let row = i * n + j;
                for l in 0..n {
                    system[row * nn + l * n + j] += a[i * n + l];
                    system[row * nn + i * n + l] += a[j * n + l];
                }
            }
        }
        let mut p: Vec<f64> = q.iter().map(|v| -v).collect();
        let mut piv = vec![0; nn];
        lu_factor(&mut system, nn, &mut piv)
            .map_err(|_| Error::new("the energy balance model has no stationary state"))?;
        lu_solve(&system, &piv, nn, &mut p);

        let e = &self.matrix_d;
        let mut ep = vec![0.0; nn];
        matmul(e, &p, n, &mut ep);
        let mut q_d = vec![0.0; nn];
        for i in 0..n {
            for j in 0..n {
                let mut epe = 0.0;
                for l in 0..n {
                    epe += ep[i * n + l] * e[j * n + l];
                }
                q_d[i * n + j] = p[i * n + j] - epe;
            }
        }
        for i in 0..n {
            for j in i + 1..n {
                let mean = (q_d[i * n + j] + q_d[j * n + i]) / 2.0;
                q_d[i * n + j] = mean;
                q_d[j * n + i] = mean;
            }
        }
        Ok(q_d)
    }

    /// A lower-triangular `L` with `L Lᵀ = Q_d`, for drawing the noise as
    /// `w = L z` with `z` standard normal.
    pub fn noise_factor(&self, config: &ClimateConfig) -> Result<Vec<f64>, Error> {
        Ok(cholesky_psd(&self.noise_covariance(config)?, self.n_state))
    }

    /// Equilibrium climate sensitivity and transient climate response, K.
    ///
    /// Diagonalising the temperature part of `A` writes the surface response
    /// to a step in forcing as a sum of exponentials with timescales `τₖ`
    /// and coefficients `qₖ`:
    ///
    /// ```text
    /// ECS = F₂ₓ Σ qₖ
    /// TCR = F₂ₓ Σ qₖ (1 − τₖ/D (1 − e^(−D/τₖ)))
    /// ```
    ///
    /// with `F₂ₓ = F₄ₓ / 2` and `D = ln 2 / ln 1.01 ≈ 69.7` years, the time
    /// CO₂ takes to double at 1 % a year (Leach et al. 2021, eqs. 13 and 14,
    /// which round `D` to 70 years; FaIR does not). The matrix is tridiagonal with positive off-diagonal
    /// products, so it is similar to a symmetric matrix and its eigenvalues
    /// are found by Jacobi rotations.
    pub fn sensitivity(&self, config: &ClimateConfig) -> (f64, f64) {
        let n = self.n_state;
        let m = n - 1;
        let a = |i: usize, j: usize| self.matrix[(i + 1) * n + j + 1];
        let mut sym = vec![0.0; m * m];
        for i in 0..m {
            sym[i * m + i] = a(i, i);
            if i + 1 < m {
                let off = (a(i, i + 1) * a(i + 1, i)).sqrt();
                sym[i * m + i + 1] = off;
                sym[(i + 1) * m + i] = off;
            }
        }
        let (values, vectors) = symmetric_eigen(&sym, m);
        let f2x = config.forcing_4co2 * 0.5;
        let doubling = doubling_time_1pct();
        let (mut ecs, mut tcr) = (0.0, 0.0);
        for (k, &value) in values.iter().enumerate() {
            let timescale = -1.0 / value;
            let w = vectors[k]; // first component of eigenvector k
            let coefficient = timescale * w * w / config.ocean_heat_capacity[0];
            ecs += coefficient;
            tcr +=
                coefficient * (1.0 - timescale / doubling * (1.0 - (-doubling / timescale).exp()));
        }
        (f2x * ecs, f2x * tcr)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> ClimateConfig {
        ClimateConfig {
            ocean_heat_capacity: vec![4.0, 20.0, 80.0],
            ocean_heat_transfer: vec![1.2, 2.5, 0.9],
            deep_ocean_efficacy: 1.2,
            gamma_autocorrelation: 2.5,
            sigma_eta: 0.5,
            sigma_xi: 0.4,
            forcing_4co2: 8.0,
            seed: 1,
        }
    }

    #[test]
    fn constant_forcing_reaches_equilibrium() {
        let cfg = config();
        let ebm = EnergyBalance::new(&cfg).unwrap();
        let mut state = vec![0.0; 4];
        let mut next = vec![0.0; 4];
        for _ in 0..20000 {
            ebm.step(&state, 4.0, None, &mut next);
            std::mem::swap(&mut state, &mut next);
        }
        // every layer ends at F / κ₁, and ECS is F₂ₓ / κ₁
        for t in &state[1..] {
            assert!((t - 4.0 / 1.2).abs() < 1e-9, "{state:?}");
        }
        let (ecs, tcr) = ebm.sensitivity(&cfg);
        assert!((ecs - 4.0 / 1.2).abs() < 1e-12);
        assert!(tcr > 0.5 * ecs && tcr < ecs);
    }

    #[test]
    fn noise_covariance_solves_lyapunov() {
        let cfg = config();
        let ebm = EnergyBalance::new(&cfg).unwrap();
        let q = ebm.noise_covariance(&cfg).unwrap();
        let l = ebm.noise_factor(&cfg).unwrap();
        for i in 0..4 {
            for j in 0..4 {
                let llt: f64 = (0..4).map(|k| l[i * 4 + k] * l[j * 4 + k]).sum();
                assert!((llt - q[i * 4 + j]).abs() < 1e-12 * q[0].abs().max(1.0));
            }
        }
        // the forcing component is an Ornstein–Uhlenbeck process:
        // variance over one step is σ²(1 − e^(−2γ)) / 2γ
        let want = 0.25 * (1.0 - (-5.0_f64).exp()) / 5.0;
        assert!((q[0] - want).abs() < 1e-14);
    }

    /// What the documentation of `sigma_xi` says it does to the variance of
    /// `T₁`: a growth rate of `(σ_ξ/C₁)²`, less what damping takes away.
    #[test]
    fn sigma_xi_is_a_rate_of_variance_before_damping() {
        let share = |slower: f64| {
            let mut cfg = config();
            cfg.sigma_eta = 0.0;
            for kappa in &mut cfg.ocean_heat_transfer {
                *kappa /= slower;
            }
            let ebm = EnergyBalance::new(&cfg).unwrap();
            let rate = (cfg.sigma_xi / cfg.ocean_heat_capacity[0]).powi(2);
            ebm.noise_covariance(&cfg).unwrap()[4 + 1] / rate
        };
        assert!((share(1e5) - 1.0).abs() < 1e-4, "{}", share(1e5));
        assert!(share(1.0) < 0.6, "{}", share(1.0));
    }
}
