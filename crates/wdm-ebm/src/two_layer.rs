//! The two-layer global energy balance model.
//!
//! The surface layer (atmosphere, land and the upper ocean, temperature `T`)
//! takes the forcing and loses heat to space and to the deep ocean
//! (temperature `T₀`):
//!
//! ```text
//! C  dT/dt  = F(t) − λ T − ε γ (T − T₀)
//! C₀ dT₀/dt =              γ (T − T₀)
//! N         = F(t) − λ T − (ε − 1) γ (T − T₀)      top-of-atmosphere imbalance
//! ```
//!
//! `N` is the sum of the two heat uptakes, so the model conserves energy. With
//! `ε = 1` this is the model of Gregory (2000), Held et al. (2010),
//! <https://doi.org/10.1175/2009JCLI3466.1>, and Geoffroy et al. (2013a),
//! <https://doi.org/10.1175/JCLI-D-12-00195.1>. An efficacy `ε` above one lets
//! heat going into the deep ocean cool the surface more than the same number
//! of watts of forcing would (Geoffroy et al. 2013b,
//! <https://doi.org/10.1175/JCLI-D-12-00196.1>).
//!
//! # Solution
//!
//! The system is linear with two real decay rates `1/τ_f` (years) and `1/τ_s`
//! (centuries). In the coordinates that decay independently it is solved
//! exactly for a forcing that is a straight line between the given points, so
//! the result does not depend on a step size.

/// Parameters. Heat capacities in W yr m⁻² K⁻¹, the others in W m⁻² K⁻¹.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwoLayer {
    /// `C`, heat capacity of the surface layer.
    pub surface_capacity: f64,
    /// `C₀`, heat capacity of the deep ocean.
    pub deep_capacity: f64,
    /// `λ`, the feedback parameter: extra heat lost to space per degree.
    pub feedback: f64,
    /// `γ`, heat passed to the deep ocean per degree of difference.
    pub exchange: f64,
    /// `ε`, efficacy of deep-ocean heat uptake; 1 leaves it out.
    pub efficacy: f64,
}

impl Default for TwoLayer {
    /// The multi-model mean for the two-layer model of Geoffroy et al. (2013),
    /// without efficacy. Values from Table 2, p. 15 of
    /// <https://arxiv.org/abs/2411.10768v2>.
    ///
    /// The same row has 6.9 W m⁻² for four times the CO₂, so 3.45 for a
    /// doubling. With that, [`ecs`](Self::ecs) is 3.05 K and
    /// [`tcr`](Self::tcr) 1.88 K. With 3.93, the value of IPCC AR6, the same
    /// parameters give 3.48 and 2.14, which are not the CMIP5 mean.
    fn default() -> Self {
        TwoLayer {
            surface_capacity: 7.3,
            deep_capacity: 106.0,
            feedback: 1.13,
            exchange: 0.73,
            efficacy: 1.0,
        }
    }
}

/// How the surface temperature splits into a fast and a slow part.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Modes {
    /// Fast e-folding time `τ_f`, years.
    pub fast_time: f64,
    /// Slow e-folding time `τ_s`, years.
    pub slow_time: f64,
    /// `a_f`: share of the equilibrium warming after a step that comes fast.
    pub fast_share: f64,
    /// `a_s = 1 − a_f`: the share that comes slowly.
    pub slow_share: f64,
}

/// Temperatures in K and fluxes in W m⁻², one value per forcing point.
#[derive(Debug, Clone, PartialEq)]
pub struct TwoLayerRun {
    /// Surface temperature change `T`.
    pub surface: Vec<f64>,
    /// Deep-ocean temperature change `T₀`.
    pub deep: Vec<f64>,
    /// Top-of-atmosphere imbalance `N`, positive into the Earth.
    pub imbalance: Vec<f64>,
    /// The part of `surface` that decays with `τ_f`.
    pub fast: Vec<f64>,
    /// The part of `surface` that decays with `τ_s`; `fast + slow = surface`.
    pub slow: Vec<f64>,
}

impl TwoLayer {
    /// Check that every parameter is finite and positive.
    pub fn validate(&self) -> Result<(), String> {
        for (name, value) in [
            ("surface heat capacity", self.surface_capacity),
            ("deep heat capacity", self.deep_capacity),
            ("feedback parameter", self.feedback),
            ("heat exchange", self.exchange),
            ("efficacy", self.efficacy),
        ] {
            if !(value.is_finite() && value > 0.0) {
                return Err(format!("the {name} must be a positive number, not {value}"));
            }
        }
        Ok(())
    }

    /// Decay rates of the fast and the slow mode, 1/yr: the roots `r` of
    ///
    /// ```text
    /// r² − b r + λγ/(C C₀) = 0,   b = (λ + εγ)/C + γ/C₀
    /// ```
    fn rates(&self) -> (f64, f64) {
        let b = (self.feedback + self.efficacy * self.exchange) / self.surface_capacity
            + self.exchange / self.deep_capacity;
        let product = self.feedback * self.exchange / (self.surface_capacity * self.deep_capacity);
        let fast = 0.5 * (b + (b * b - 4.0 * product).sqrt());
        // From the product of the roots: the difference would lose digits.
        (fast, product / fast)
    }

    /// For each mode: how fast forcing drives its part of `T`, and the ratio
    /// of `T₀` to `T` in it, `γ / (γ − C₀ r)`.
    fn modes_inner(&self) -> [(f64, f64, f64); 2] {
        let (fast, slow) = self.rates();
        let ratio = |r: f64| self.exchange / (self.exchange - self.deep_capacity * r);
        let (rf, rs) = (ratio(fast), ratio(slow));
        // A push on T alone: the parts add up to 1/C in T and to 0 in T₀.
        let drive_fast = rs / (rs - rf) / self.surface_capacity;
        let drive_slow = -rf / (rs - rf) / self.surface_capacity;
        [(fast, drive_fast, rf), (slow, drive_slow, rs)]
    }

    /// The two time scales and their shares of the warming after a step:
    ///
    /// ```text
    /// T(t) = F/λ · ( 1 − a_f e^(−t/τ_f) − a_s e^(−t/τ_s) )
    /// ```
    ///
    /// Geoffroy et al. (2013a).
    pub fn modes(&self) -> Modes {
        let [(rf, df, _), (rs, ds, _)] = self.modes_inner();
        Modes {
            fast_time: 1.0 / rf,
            slow_time: 1.0 / rs,
            fast_share: self.feedback * df / rf,
            slow_share: self.feedback * ds / rs,
        }
    }

    /// Equilibrium climate sensitivity: the warming that ends the imbalance
    /// for a doubling of CO₂, `F₂ₓ / λ`.
    pub fn ecs(&self, doubling_forcing: f64) -> f64 {
        doubling_forcing / self.feedback
    }

    /// Transient climate response: the warming when CO₂, rising by 1% a year,
    /// has doubled. That takes 70 years (`ln 2 / ln 1.01` is 69.7), and the
    /// forcing rises in a straight line to `F₂ₓ`:
    ///
    /// ```text
    /// TCR = F₂ₓ/λ · ( 1 − a_f τ_f/70 (1 − e^(−70/τ_f)) − a_s τ_s/70 (1 − e^(−70/τ_s)) )
    /// ```
    ///
    /// The linear-forcing solution of Geoffroy et al. (2013a) at year 70.
    pub fn tcr(&self, doubling_forcing: f64) -> f64 {
        const YEARS: f64 = 70.0;
        let m = self.modes();
        let lag = |share: f64, time: f64| share * time / YEARS * (1.0 - (-YEARS / time).exp());
        self.ecs(doubling_forcing)
            * (1.0 - lag(m.fast_share, m.fast_time) - lag(m.slow_share, m.slow_time))
    }

    /// Run from rest. `forcing[i]` is the forcing at `i * step_years`, and is
    /// joined up with straight lines. A first value other than zero is a step
    /// at time zero.
    pub fn run(&self, forcing: &[f64], step_years: f64) -> Result<TwoLayerRun, String> {
        self.validate()?;
        if !(step_years.is_finite() && step_years > 0.0) {
            return Err(format!("the time step must be positive, not {step_years}"));
        }
        if let Some(i) = forcing.iter().position(|f| !f.is_finite()) {
            return Err(format!("forcing value {i} is not a finite number"));
        }
        let modes = self.modes_inner();
        // Within a step f(t) = f₀ + (f₁ − f₀) t/h, and a mode follows
        // dy/dt = −r y + d f(t), whose solution at the end of the step is
        //   y₁ = y₀ e^(−rh) + d ( f₀ φ₁ + (f₁ − f₀) φ₂/h )
        // with φ₁ = (1 − e^(−rh))/r and φ₂ = (h − φ₁)/r.
        let h = step_years;
        let steps = modes.map(|(r, drive, _)| {
            let z = r * h;
            let phi1 = -(-z).exp_m1() / r;
            let phi2_by_h = if z < 1e-3 {
                // The difference loses digits for a short step: use its series.
                h * (0.5 - z / 6.0 + z * z / 24.0 - z * z * z / 120.0)
            } else {
                (h - phi1) / z
            };
            ((-z).exp(), drive * phi1, drive * phi2_by_h)
        });
        let n = forcing.len();
        let mut run = TwoLayerRun {
            surface: Vec::with_capacity(n),
            deep: Vec::with_capacity(n),
            imbalance: Vec::with_capacity(n),
            fast: Vec::with_capacity(n),
            slow: Vec::with_capacity(n),
        };
        let mut y = [0.0; 2];
        for (i, &f) in forcing.iter().enumerate() {
            if i > 0 {
                let before = forcing[i - 1];
                for (y, (decay, hold, ramp)) in y.iter_mut().zip(steps) {
                    *y = *y * decay + before * hold + (f - before) * ramp;
                }
            }
            let surface = y[0] + y[1];
            let deep = modes[0].2 * y[0] + modes[1].2 * y[1];
            let imbalance = f
                - self.feedback * surface
                - (self.efficacy - 1.0) * self.exchange * (surface - deep);
            crate::check_finite(&[surface, deep, imbalance, y[0], y[1]])?;
            run.surface.push(surface);
            run.deep.push(deep);
            run.imbalance.push(imbalance);
            run.fast.push(y[0]);
            run.slow.push(y[1]);
        }
        Ok(run)
    }
}
